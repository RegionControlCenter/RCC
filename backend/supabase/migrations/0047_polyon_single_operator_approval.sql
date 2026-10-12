\set ON_ERROR_STOP on
-- PolyON: authenticated authorised operator may explicitly approve their own change.
-- Identity, reason, immutable digest and approval audit are retained.
CREATE OR REPLACE FUNCTION console.begin_change_approval(
  p_request_id uuid,
  p_approver_id uuid,
  p_reason text
) RETURNS console.change_approval
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE
  change_row console.change_request;
  approval console.change_approval;
  event_digest text;
BEGIN
  IF length(btrim(p_reason)) < 8 THEN RAISE EXCEPTION 'approval reason is required'; END IF;
  SELECT * INTO change_row FROM console.change_request WHERE request_id = p_request_id FOR UPDATE;
  IF NOT FOUND OR change_row.status <> 'authorized' THEN RAISE EXCEPTION 'change request is not awaiting approval'; END IF;
  INSERT INTO console.change_approval (request_id, approver_id, reason, status)
  VALUES (p_request_id, p_approver_id, btrim(p_reason), 'intent')
  ON CONFLICT (request_id, approver_id) DO UPDATE SET reason = EXCLUDED.reason
  RETURNING * INTO approval;
  event_digest := encode(digest(concat_ws('|', p_request_id::text, p_approver_id::text, btrim(p_reason), 'approval-intent'), 'sha256'), 'hex');
  INSERT INTO audit.event (request_id, correlation_id, actor_type, actor_id, action, target_type, target_id, reason, phase, result, event_hash)
  VALUES (p_request_id, p_request_id::text, 'human', p_approver_id, 'change-approval', 'declarative-change', change_row.target, btrim(p_reason), 'authorized', 'approval-intent', event_digest)
  ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN approval;
END;
$$;


UPDATE console.host_operation_type SET requires_second_person=false WHERE requires_second_person;
ALTER TABLE console.host_operation_type ALTER COLUMN requires_second_person SET DEFAULT false;

-- Retain every state/digest/assignment/lease guard except the obsolete distinct-person rule.
CREATE OR REPLACE FUNCTION console.enforce_host_operation_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, console
AS $$
DECLARE
  mode text;
  spec record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN
      RAISE EXCEPTION 'host operations must be created in the requested state';
    END IF;
    IF NEW.content_digest IS NULL THEN
      RAISE EXCEPTION 'host operation must carry a content digest at creation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id
     OR NEW.request_id <> OLD.request_id
     OR NEW.host_uuid <> OLD.host_uuid
     OR NEW.control_center_id <> OLD.control_center_id
     OR NEW.operation <> OLD.operation
     OR NEW.requested_by <> OLD.requested_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'host operation identity is immutable';
  END IF;

  IF OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'completed host operation % is immutable', OLD.id;
  END IF;

  -- Reviewed content is frozen: what an approver saw is what runs.
  IF (OLD.status <> 'requested' OR NEW.status <> 'requested')
     AND (NEW.parameters IS DISTINCT FROM OLD.parameters
          OR NEW.reason IS DISTINCT FROM OLD.reason
          OR NEW.content_digest IS DISTINCT FROM OLD.content_digest) THEN
    RAISE EXCEPTION 'reviewed host operation content is immutable';
  END IF;

  IF NEW.status <> OLD.status
     AND NOT console.host_operation_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'illegal host operation transition % -> %', OLD.status, NEW.status;
  END IF;

  SELECT * INTO spec FROM console.host_operation_type WHERE operation = NEW.operation;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown host operation type %', NEW.operation;
  END IF;

  -- Approval rules.
  IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
    IF NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN
      RAISE EXCEPTION 'approval must record the approver and time';
    END IF;
    IF NEW.approved_digest IS DISTINCT FROM NEW.content_digest THEN
      RAISE EXCEPTION 'approval must bind the current content digest';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM console.operator_control_center a
      WHERE a.user_id = NEW.approved_by
        AND a.control_center_id = NEW.control_center_id
        AND (a.expires_at IS NULL OR a.expires_at > now())
    ) THEN
      RAISE EXCEPTION 'approver is not currently assigned to control center %', NEW.control_center_id;
    END IF;
  END IF;

  -- Nothing may reach an agent without a binding approval.
  IF NEW.status IN ('preparing', 'dispatchable', 'leased', 'running')
     AND (NEW.approved_by IS NULL OR NEW.approved_digest IS DISTINCT FROM NEW.content_digest) THEN
    RAISE EXCEPTION 'host operation % has no approval bound to its current content', NEW.id;
  END IF;

  -- Maintenance-bearing operations must carry preparation evidence.
  IF NEW.status = 'dispatchable' AND spec.requires_maintenance
     AND COALESCE(NEW.maintenance->>'prepared', 'false') <> 'true' THEN
    RAISE EXCEPTION 'operation % requires completed Kubernetes maintenance preparation', NEW.operation;
  END IF;

  -- A lease may only be handed out from dispatchable, and must be bounded.
  IF NEW.status = 'leased' AND OLD.status <> 'leased' THEN
    IF NEW.lease_owner IS NULL OR NEW.lease_expires_at IS NULL THEN
      RAISE EXCEPTION 'lease must record an owner and an expiry';
    END IF;
    IF NEW.lease_attempt <= OLD.lease_attempt THEN
      RAISE EXCEPTION 'each lease must use a new attempt number';
    END IF;
    IF NEW.lease_expires_at > now() + make_interval(secs => spec.max_lease_seconds) THEN
      RAISE EXCEPTION 'lease for % exceeds its maximum of % seconds', NEW.operation, spec.max_lease_seconds;
    END IF;
  END IF;

  -- Guarding only the entry edge would leave the bound trivially escapable: an
  -- UPDATE that leaves the row leased could hand it to a different owner, or
  -- push the expiry out arbitrarily, without ever crossing into 'leased'. The
  -- lease is what stops a second executor picking the same work up, so it is
  -- fixed for as long as it is held.
  IF OLD.status IN ('leased', 'running') AND NEW.status IN ('leased', 'running') THEN
    IF NEW.lease_attempt IS DISTINCT FROM OLD.lease_attempt THEN
      RAISE EXCEPTION 'the attempt number of a held lease cannot change';
    END IF;
    IF NEW.lease_owner IS DISTINCT FROM OLD.lease_owner THEN
      RAISE EXCEPTION 'a held lease cannot change owner';
    END IF;
    IF NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at THEN
      RAISE EXCEPTION 'a held lease cannot be extended';
    END IF;
  END IF;

  -- Returning a started operation to the queue would risk a second execution.
  IF OLD.status = 'running' AND NEW.status = 'dispatchable' THEN
    RAISE EXCEPTION 'a started host operation can never become dispatchable again';
  END IF;
  IF OLD.status = 'leased' AND NEW.status = 'dispatchable' AND OLD.started_at IS NOT NULL THEN
    RAISE EXCEPTION 'lease expiry cannot requeue an operation that already started';
  END IF;

  IF NEW.status = 'running' AND NEW.started_at IS NULL THEN
    RAISE EXCEPTION 'a running host operation must record started_at';
  END IF;
  IF OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'started_at is immutable once set';
  END IF;

  -- The attempt that reports a result must be the attempt that was leased.
  IF NEW.status IN ('succeeded', 'failed') AND NEW.result IS NULL THEN
    RAISE EXCEPTION 'a finished host operation must carry its result receipt';
  END IF;
  IF NEW.result IS NOT NULL AND NEW.result_digest IS NULL THEN
    RAISE EXCEPTION 'a stored result must carry its digest';
  END IF;
  -- A receipt names the attempt it belongs to. Filing one against a different
  -- attempt is how a result from a lease that was already superseded gets
  -- recorded as the outcome of the current one. Results the platform generates
  -- itself — a refused maintenance preparation, say — carry no attempt, and
  -- there is nothing to check.
  IF NEW.result ? 'attempt'
     AND (NEW.result->>'attempt') IS DISTINCT FROM NEW.lease_attempt::text THEN
    RAISE EXCEPTION 'a receipt from attempt % cannot be filed against attempt %',
      NEW.result->>'attempt', NEW.lease_attempt;
  END IF;
  IF OLD.result IS NOT NULL AND NEW.result IS DISTINCT FROM OLD.result THEN
    RAISE EXCEPTION 'host operation results are immutable';
  END IF;
  -- The digest is what pins the bytes the agent signed. Leaving it out of the
  -- immutability rule would let the stored result stay put while the thing that
  -- proves it is what arrived was rewritten.
  IF OLD.result_digest IS NOT NULL AND NEW.result_digest IS DISTINCT FROM OLD.result_digest THEN
    RAISE EXCEPTION 'a stored result digest cannot be rewritten';
  END IF;

  -- Stage boundary: a read-only control center never dispatches anything.
  IF NEW.status IN ('dispatchable', 'leased', 'running') THEN
    SELECT host_control_mode INTO mode FROM console.control_center WHERE id = NEW.control_center_id;
    IF mode IS DISTINCT FROM 'governed-write' THEN
      RAISE EXCEPTION 'control center % is in read-only host_control_mode; dispatch is refused', NEW.control_center_id;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
