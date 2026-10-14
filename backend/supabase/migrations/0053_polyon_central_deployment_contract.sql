\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF (SELECT count(*) FROM console.consumer_contract WHERE consumer_id='rcc-agent-workload' AND reconciler='polyon-workload-reconciler') <> 1 THEN
    RAISE EXCEPTION 'Existing bounded workload authority must be installed before central management';
  END IF;
END $$;
-- Declarative scope only. No new human permission, bypass, namespace or writer.
UPDATE console.consumer_contract
SET display_name='PolyON Reviewed Deployment Control',
    metadata=metadata || '{"scope":"reviewed Deployment restart, scale, set-image; polyon-rcc-change only","clusterBinding":"immutable desiredState.cluster.clusterId and clusterUid; absent preserves legacy local execution","approval":"existing explicit user approval and additional authentication"}'::jsonb
WHERE consumer_id='rcc-agent-workload' AND reconciler='polyon-workload-reconciler';
COMMIT;
