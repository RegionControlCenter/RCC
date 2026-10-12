\set ON_ERROR_STOP on
BEGIN;
INSERT INTO console.consumer_contract(consumer_id,display_name,owner_kind,supabase_schemas,storage_buckets,gitea_repository,gitea_path,reconciler,observability_claim,status,metadata)
SELECT 'rcc-agent-network','PolyON Network Operations','console-native',ARRAY['console','audit'],ARRAY[]::text[],gitea_repository,'rcc-agent-network/','polyon-network-reconciler','rcc-agent','Unknown','{"contract":"polyon.rcc.agent-proposal/v1","scope":"Ingress and namespaced Certificate only; approved merged revisions"}'::jsonb
FROM console.consumer_contract WHERE consumer_id='rcc-agent-k8s'
ON CONFLICT(consumer_id) DO UPDATE SET gitea_repository=EXCLUDED.gitea_repository;
CREATE OR REPLACE FUNCTION console.claim_change_reconcile(
  p_reconciler text,
  p_limit integer DEFAULT 1
) RETURNS TABLE (
  outbox_id uuid,
  request_id uuid,
  outbox_kind text,
  attempt integer,
  action text,
  target text,
  reason text,
  git_repo text,
  git_ref text,
  git_commit_sha text,
  desired_revision text,
  merge_revision text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, console
AS $$
BEGIN
  IF length(btrim(coalesce(p_reconciler, ''))) < 3 THEN
    RAISE EXCEPTION 'reconciler name is required';
  END IF;

  UPDATE console.change_outbox o
  SET status = 'dead-letter', last_error = 'reconciler lease exhausted', updated_at = clock_timestamp()
  FROM console.change_execution e
  WHERE e.request_id = o.request_id
    AND e.reconciler = btrim(p_reconciler)
    AND o.status = 'dispatching'
    AND o.locked_at < clock_timestamp() - interval '5 minutes'
    AND o.attempts >= 8;

  RETURN QUERY
  WITH candidate AS (
    SELECT o.id
    FROM console.change_outbox o
    JOIN console.change_execution e ON e.request_id = o.request_id
    JOIN console.change_request c ON c.request_id = o.request_id
    WHERE e.reconciler = btrim(p_reconciler)
      AND c.status = 'committed'
      AND o.attempts < 8
      AND (
        (o.status = 'queued' AND o.next_attempt_at <= clock_timestamp())
        OR (o.status = 'dispatching' AND o.locked_at < clock_timestamp() - interval '5 minutes')
      )
    ORDER BY o.created_at
    FOR UPDATE OF o SKIP LOCKED
    LIMIT greatest(1, least(coalesce(p_limit, 1), 10))
  ), claimed AS (
    UPDATE console.change_outbox o
    SET status = 'dispatching', attempts = o.attempts + 1,
        locked_at = clock_timestamp(), updated_at = clock_timestamp(), last_error = NULL
    FROM candidate c
    WHERE o.id = c.id
    RETURNING o.id, o.request_id, o.kind, o.attempts
  ), execution_update AS (
    UPDATE console.change_execution e
    SET reconciler_status = 'Reconciling', attempt_count = e.attempt_count + 1,
        updated_at = clock_timestamp(), last_error = NULL
    FROM claimed c
    WHERE e.request_id = c.request_id
    RETURNING e.request_id, e.desired_revision, e.merge_revision
  )
  SELECT c.id, c.request_id, c.kind, c.attempts,
         r.action, r.target, r.reason, r.git_repo, r.git_ref, r.git_commit_sha,
         e.desired_revision, e.merge_revision
  FROM claimed c
  JOIN console.change_request r ON r.request_id = c.request_id
  JOIN execution_update e ON e.request_id = c.request_id;
END;
$$;

REVOKE ALL ON FUNCTION console.claim_change_reconcile(text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION console.claim_change_reconcile(text, integer) TO opensphere_console_backend;
NOTIFY pgrst,'reload schema';
COMMIT;
