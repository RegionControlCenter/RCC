\set ON_ERROR_STOP on
BEGIN;
-- Retain every explicitly disabled/selected tool and all key/model/role choices.
-- NULL continues to mean the dynamically discovered catalog, not an empty list.
UPDATE console.agent_policy SET enabled_tools =
  ARRAY(SELECT DISTINCT unnest(enabled_tools || ARRAY['agent_status','ingress_delete_plan']) ORDER BY 1),
  updated_at = clock_timestamp()
WHERE enabled_tools IS NOT NULL AND NOT enabled_tools @> ARRAY['agent_status','ingress_delete_plan'];
UPDATE console.consumer_contract SET metadata = metadata ||
  '{"contract":"polyon.rcc.agent-proposal/v1","scope":"typed Ingress create/update; reviewed Ingress delete with UID/generation/resource digest; Certificate apply only; protected RCC management and controller-owned Ingress; explicit operator approval and verified receipt"}'::jsonb
WHERE consumer_id = 'rcc-agent-network';
NOTIFY pgrst,'reload schema';
COMMIT;
