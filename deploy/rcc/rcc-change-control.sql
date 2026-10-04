\set ON_ERROR_STOP on

-- PolyON RCC governed change control (CC1/CC2 baseline add-on).
--
-- The RCC Supabase baseline (deploy/rcc/supabase-baseline.sql) carries
-- console.change_request and audit.event but not the Gitea change-control
-- projection that the Console Backend's governedChange() needs. This file is
-- the RCC-scoped equivalent of the OpenSphere numbered migrations
-- 0003 (begin_change/record_change_commit), 0009 (consumer_contract,
-- change_execution, change_outbox, webhook/reconcile receipts and their RPCs)
-- and 0010 (change_approval), WITHOUT the OpenSphere consumer seeds
-- (manual/oaa-gateway/extensions/subshell).
--
-- RCC difference: console.change_request.control_center_id is NOT NULL here.
-- begin_change() (copied verbatim from 0003) does not know about control
-- centers, so the column default is bound to this control center.
--
-- Nothing in this file applies anything to Kubernetes. A governed change is a
-- Gitea pull request that a SECOND operator must approve (the creator cannot,
-- enforced both here and in the backend), merged only by the polyon-control
-- account under the branch protection installed by control-plane-bootstrap.ps1.
-- Merged requests are queued in change_outbox for a reconciler; no reconciler
-- is installed on CC1, so nothing is ever applied automatically.
--
-- Required psql variable: rcc_control_center_id (e.g. cc1). Idempotent.

\if :{?rcc_control_center_id}
\else
  \echo 'rcc_control_center_id psql variable is required (e.g. -v rcc_control_center_id=cc1)'
  SELECT 1/0 AS rcc_control_center_id_is_required;
\endif

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

SELECT set_config('rcc.control_center_id', :'rcc_control_center_id', false);

DO $$
DECLARE cc text := current_setting('rcc.control_center_id');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM console.control_center WHERE id = cc) THEN
    RAISE EXCEPTION 'control center % is not registered in console.control_center', cc;
  END IF;
  EXECUTE format('ALTER TABLE console.change_request ALTER COLUMN control_center_id SET DEFAULT %L', cc);
END
$$;

-- ── projection tables (0009) ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS console.consumer_contract (
  consumer_id text PRIMARY KEY CHECK (consumer_id ~ '^[a-z][a-z0-9._-]{1,127}$'),
  display_name text NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('console-native', 'oaa', 'subshell', 'extension')),
  supabase_schemas text[] NOT NULL DEFAULT '{}',
  storage_buckets text[] NOT NULL DEFAULT '{}',
  gitea_repository text,
  gitea_path text,
  reconciler text,
  observability_claim text,
  desired_revision text,
  applied_revision text,
  status text NOT NULL DEFAULT 'Unknown' CHECK (status IN ('Ready', 'Degraded', 'NotReady', 'Unknown')),
  last_observed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS console.observability_claim (
  consumer_id text PRIMARY KEY REFERENCES console.consumer_contract(consumer_id) ON DELETE CASCADE,
  requested_capabilities text[] NOT NULL DEFAULT '{}',
  binding_name text,
  binding_namespace text,
  phase text NOT NULL DEFAULT 'NotConfigured'
    CHECK (phase IN ('NotConfigured', 'Requested', 'Pending', 'Connected', 'Degraded', 'Stale', 'Lost', 'Denied', 'Incompatible')),
  observed_at timestamptz,
  freshness_seconds integer CHECK (freshness_seconds IS NULL OR freshness_seconds >= 0),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS console.change_execution (
  request_id uuid PRIMARY KEY REFERENCES console.change_request(request_id) ON DELETE CASCADE,
  branch text NOT NULL,
  pull_number integer,
  pull_url text,
  desired_revision text,
  merge_revision text,
  reconciler text,
  reconciler_status text NOT NULL DEFAULT 'NotScheduled'
    CHECK (reconciler_status IN ('NotScheduled', 'Queued', 'Reconciling', 'Applied', 'Failed', 'Unknown', 'Drifted')),
  drift_status text NOT NULL DEFAULT 'Unknown'
    CHECK (drift_status IN ('InSync', 'Drifted', 'Unknown')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS console.change_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE REFERENCES console.change_request(request_id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'gitea-merged' CHECK (kind IN ('gitea-merged', 'reconcile-retry', 'rollback')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'dispatching', 'completed', 'failed', 'dead-letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS change_outbox_ready_idx ON console.change_outbox (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS console.gitea_webhook_receipt (
  delivery_id text PRIMARY KEY CHECK (length(delivery_id) BETWEEN 1 AND 255),
  event_type text NOT NULL,
  repository text,
  request_id uuid REFERENCES console.change_request(request_id) ON DELETE SET NULL,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^sha256:[0-9a-f]{64}$'),
  signature_valid boolean NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('accepted', 'duplicate', 'rejected', 'ignored', 'failed')),
  error_code text,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS gitea_webhook_request_idx ON console.gitea_webhook_receipt (request_id, received_at DESC);

CREATE TABLE IF NOT EXISTS console.reconcile_receipt (
  operation_id text PRIMARY KEY CHECK (length(operation_id) BETWEEN 1 AND 255),
  request_id uuid NOT NULL REFERENCES console.change_request(request_id) ON DELETE CASCADE,
  reconciler text NOT NULL,
  desired_revision text,
  applied_revision text,
  observed_generation bigint,
  succeeded boolean NOT NULL,
  result text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE console.consumer_contract ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.observability_claim ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.change_execution ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.change_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.gitea_webhook_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.reconcile_receipt ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS console_backend_consumer_contract ON console.consumer_contract;
CREATE POLICY console_backend_consumer_contract ON console.consumer_contract FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS console_backend_observability_claim ON console.observability_claim;
CREATE POLICY console_backend_observability_claim ON console.observability_claim FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS console_backend_change_execution ON console.change_execution;
CREATE POLICY console_backend_change_execution ON console.change_execution FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS console_backend_change_outbox ON console.change_outbox;
CREATE POLICY console_backend_change_outbox ON console.change_outbox FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS console_backend_gitea_webhook_receipt ON console.gitea_webhook_receipt;
CREATE POLICY console_backend_gitea_webhook_receipt ON console.gitea_webhook_receipt FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS console_backend_reconcile_receipt ON console.reconcile_receipt;
CREATE POLICY console_backend_reconcile_receipt ON console.reconcile_receipt FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON console.consumer_contract, console.observability_claim,
  console.change_execution, console.change_outbox, console.gitea_webhook_receipt,
  console.reconcile_receipt TO opensphere_console_backend;

-- ── RPCs (0003 begin/commit, 0009 proposal/failure/queue/reconcile) ────────
CREATE OR REPLACE FUNCTION console.begin_change(
  p_request_id uuid,
  p_idempotency_key text,
  p_actor_type text,
  p_actor_id uuid,
  p_action text,
  p_target text,
  p_reason text,
  p_payload_digest text DEFAULT NULL
) RETURNS console.change_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE
  created console.change_request;
  hash_input text;
  event_digest text;
BEGIN
  IF length(btrim(p_reason)) < 4 THEN RAISE EXCEPTION 'management reason is required'; END IF;
  IF p_actor_type NOT IN ('human', 'service', 'break_glass') THEN RAISE EXCEPTION 'invalid actor type'; END IF;

  INSERT INTO console.change_request (
    request_id, idempotency_key, actor_type, actor_id, action, target, reason, status
  ) VALUES (
    p_request_id, p_idempotency_key, p_actor_type, p_actor_id, p_action, p_target, btrim(p_reason), 'intent'
  )
  ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
  RETURNING * INTO created;

  IF created.request_id <> p_request_id THEN
    RETURN created;
  END IF;

  hash_input := concat_ws('|', p_request_id::text, p_actor_type, p_actor_id::text,
    p_action, p_target, btrim(p_reason), coalesce(p_payload_digest, ''), 'intent');
  event_digest := encode(digest(hash_input, 'sha256'), 'hex');
  INSERT INTO audit.event (
    request_id, correlation_id, actor_type, actor_id, action, target_type,
    target_id, reason, phase, result, payload_digest, event_hash
  ) VALUES (
    p_request_id, p_request_id::text, p_actor_type, p_actor_id, p_action, 'declarative-change',
    p_target, btrim(p_reason), 'intent', 'recorded', p_payload_digest, event_digest
  ) ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN created;
END;
$$;

CREATE OR REPLACE FUNCTION console.record_change_commit(
  p_request_id uuid,
  p_git_repo text,
  p_git_ref text,
  p_git_commit_sha text
) RETURNS console.change_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE
  changed console.change_request;
  event_digest text;
BEGIN
  IF p_git_commit_sha !~ '^[0-9a-f]{40,64}$' THEN RAISE EXCEPTION 'invalid commit sha'; END IF;
  UPDATE console.change_request SET
    status = 'committed', git_repo = p_git_repo, git_ref = p_git_ref, git_commit_sha = p_git_commit_sha
  WHERE request_id = p_request_id AND status IN ('intent', 'authorized', 'unknown')
  RETURNING * INTO changed;
  IF changed.id IS NULL THEN RAISE EXCEPTION 'change request is absent or not committable'; END IF;
  event_digest := encode(digest(concat_ws('|', p_request_id::text, p_git_repo, p_git_ref, p_git_commit_sha, 'committed'), 'sha256'), 'hex');
  INSERT INTO audit.event (
    request_id, correlation_id, actor_type, actor_id, action, target_type, target_id,
    reason, phase, result, git_commit_sha, event_hash
  ) VALUES (
    p_request_id, p_request_id::text, changed.actor_type, changed.actor_id, changed.action,
    'declarative-change', changed.target, changed.reason, 'committed', 'gitea-accepted', p_git_commit_sha, event_digest
  ) ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION console.record_change_proposal(
  p_request_id uuid,
  p_git_repo text,
  p_git_ref text,
  p_branch text,
  p_pull_number integer,
  p_pull_url text,
  p_desired_revision text
) RETURNS console.change_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE changed console.change_request; event_digest text;
BEGIN
  IF length(btrim(p_git_repo)) < 3 OR length(btrim(p_git_ref)) < 1 OR length(btrim(p_branch)) < 1 THEN
    RAISE EXCEPTION 'Gitea proposal reference is required';
  END IF;
  UPDATE console.change_request SET status = 'authorized', git_repo = btrim(p_git_repo), git_ref = btrim(p_git_ref)
  WHERE request_id = p_request_id AND status = 'intent' RETURNING * INTO changed;
  IF changed.id IS NULL THEN RAISE EXCEPTION 'change request is absent or not authorizable'; END IF;
  INSERT INTO console.change_execution (request_id, branch, pull_number, pull_url, desired_revision, reconciler_status)
  VALUES (p_request_id, btrim(p_branch), p_pull_number, nullif(btrim(p_pull_url), ''), nullif(btrim(p_desired_revision), ''), 'NotScheduled')
  ON CONFLICT (request_id) DO NOTHING;
  event_digest := encode(digest(concat_ws('|', p_request_id::text, p_git_repo, p_git_ref, p_branch, coalesce(p_pull_number::text, ''), 'authorized'), 'sha256'), 'hex');
  INSERT INTO audit.event (request_id, correlation_id, actor_type, actor_id, action, target_type, target_id, reason, phase, result, event_hash)
  VALUES (p_request_id, p_request_id::text, changed.actor_type, changed.actor_id, changed.action, 'declarative-change', changed.target, changed.reason, 'authorized', 'gitea-pr-open', event_digest)
  ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION console.record_change_failure(
  p_request_id uuid, p_result text, p_error text DEFAULT NULL
) RETURNS console.change_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE changed console.change_request; event_digest text;
BEGIN
  UPDATE console.change_request SET status = 'failed', completed_at = clock_timestamp()
  WHERE request_id = p_request_id AND status IN ('intent', 'authorized', 'committed', 'unknown') RETURNING * INTO changed;
  IF changed.id IS NULL THEN RAISE EXCEPTION 'change request is absent or terminal'; END IF;
  UPDATE console.change_execution SET reconciler_status = 'Failed', last_error = nullif(btrim(p_error), ''), updated_at = clock_timestamp() WHERE request_id = p_request_id;
  event_digest := encode(digest(concat_ws('|', p_request_id::text, p_result, coalesce(p_error, ''), 'failed'), 'sha256'), 'hex');
  INSERT INTO audit.event (request_id, correlation_id, actor_type, actor_id, action, target_type, target_id, reason, phase, result, event_hash)
  VALUES (p_request_id, p_request_id::text, changed.actor_type, changed.actor_id, changed.action, 'declarative-change', changed.target, changed.reason, 'failed', left(coalesce(p_result, 'failed'), 200), event_digest)
  ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION console.queue_change_reconcile(p_request_id uuid, p_reconciler text)
RETURNS console.change_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console
AS $$
DECLARE queued console.change_outbox;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM console.change_request WHERE request_id = p_request_id AND status = 'committed') THEN
    RAISE EXCEPTION 'only committed changes can be reconciled';
  END IF;
  INSERT INTO console.change_outbox (request_id, kind, status) VALUES (p_request_id, 'gitea-merged', 'queued')
  ON CONFLICT (request_id) DO UPDATE SET updated_at = clock_timestamp() RETURNING * INTO queued;
  UPDATE console.change_execution SET reconciler = nullif(btrim(p_reconciler), ''), reconciler_status = 'Queued', updated_at = clock_timestamp() WHERE request_id = p_request_id;
  RETURN queued;
END;
$$;

CREATE OR REPLACE FUNCTION console.record_reconcile_result(
  p_request_id uuid, p_operation_id text, p_succeeded boolean, p_result text
) RETURNS console.change_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console, audit, extensions
AS $$
DECLARE changed console.change_request; target_phase text := CASE WHEN p_succeeded THEN 'applied' ELSE 'failed' END; event_digest text;
BEGIN
  UPDATE console.change_request SET status = target_phase, k8s_operation_id = p_operation_id, completed_at = clock_timestamp()
  WHERE request_id = p_request_id AND status IN ('committed', 'unknown') RETURNING * INTO changed;
  IF changed.id IS NULL THEN RAISE EXCEPTION 'change request is absent or not reconcilable'; END IF;
  UPDATE console.change_outbox SET status = CASE WHEN p_succeeded THEN 'completed' ELSE 'failed' END, updated_at = clock_timestamp(), last_error = CASE WHEN p_succeeded THEN NULL ELSE left(p_result, 2000) END WHERE request_id = p_request_id;
  UPDATE console.change_execution SET reconciler_status = CASE WHEN p_succeeded THEN 'Applied' ELSE 'Failed' END, drift_status = CASE WHEN p_succeeded THEN 'InSync' ELSE 'Unknown' END, updated_at = clock_timestamp(), last_error = CASE WHEN p_succeeded THEN NULL ELSE left(p_result, 2000) END WHERE request_id = p_request_id;
  event_digest := encode(digest(concat_ws('|', p_request_id::text, p_operation_id, target_phase, p_result), 'sha256'), 'hex');
  INSERT INTO audit.event (request_id, correlation_id, actor_type, actor_id, action, target_type, target_id, reason, phase, result, git_commit_sha, k8s_operation_id, event_hash)
  VALUES (p_request_id, p_request_id::text, changed.actor_type, changed.actor_id, changed.action, 'declarative-change', changed.target, changed.reason, target_phase, p_result, changed.git_commit_sha, p_operation_id, event_digest)
  ON CONFLICT (request_id, phase, event_hash) DO NOTHING;
  RETURN changed;
END;
$$;

REVOKE ALL ON FUNCTION console.begin_change(uuid, text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION console.record_change_commit(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION console.begin_change(uuid, text, text, uuid, text, text, text, text) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.record_change_commit(uuid, text, text, text) TO opensphere_console_backend;
REVOKE ALL ON FUNCTION console.record_change_proposal(uuid, text, text, text, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION console.record_change_failure(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION console.queue_change_reconcile(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION console.record_reconcile_result(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION console.record_change_proposal(uuid, text, text, text, integer, text, text) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.record_change_failure(uuid, text, text) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.queue_change_reconcile(uuid, text) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.record_reconcile_result(uuid, text, boolean, text) TO opensphere_console_backend;


-- ── second-person approval (0010) ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS console.change_approval (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES console.change_request(request_id) ON DELETE CASCADE,
  approver_id uuid NOT NULL REFERENCES console.operator(user_id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 8),
  status text NOT NULL DEFAULT 'intent' CHECK (status IN ('intent', 'applied', 'failed')),
  gitea_review_id bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  error_code text,
  UNIQUE (request_id, approver_id)
);
CREATE INDEX IF NOT EXISTS change_approval_request_idx ON console.change_approval (request_id, created_at DESC);

ALTER TABLE console.change_approval ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS console_backend_change_approval ON console.change_approval;
CREATE POLICY console_backend_change_approval ON console.change_approval FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON console.change_approval TO opensphere_console_backend;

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
  IF change_row.actor_id = p_approver_id THEN RAISE EXCEPTION 'change creator cannot approve their own request'; END IF;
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

CREATE OR REPLACE FUNCTION console.record_change_approval_result(
  p_request_id uuid,
  p_approver_id uuid,
  p_succeeded boolean,
  p_gitea_review_id bigint DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS console.change_approval
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console
AS $$
DECLARE approval console.change_approval;
BEGIN
  UPDATE console.change_approval SET
    status = CASE WHEN p_succeeded THEN 'applied' ELSE 'failed' END,
    gitea_review_id = p_gitea_review_id,
    error_code = CASE WHEN p_succeeded THEN NULL ELSE nullif(btrim(p_error_code), '') END,
    completed_at = clock_timestamp()
  WHERE request_id = p_request_id AND approver_id = p_approver_id
  RETURNING * INTO approval;
  IF approval.id IS NULL THEN RAISE EXCEPTION 'approval intent is absent'; END IF;
  RETURN approval;
END;
$$;

REVOKE ALL ON FUNCTION console.begin_change_approval(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION console.record_change_approval_result(uuid, uuid, boolean, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION console.begin_change_approval(uuid, uuid, text) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.record_change_approval_result(uuid, uuid, boolean, bigint, text) TO opensphere_console_backend;
