\set ON_ERROR_STOP on
BEGIN;
UPDATE console.agent_policy SET enabled_tools=(SELECT ARRAY(SELECT DISTINCT unnest(enabled_tools||ARRAY['certificate_plan','ingress_plan','ingress_verify','domain_status','k3s_config_plan','node_config_status','node_config_request']) ORDER BY 1));
ALTER TABLE console.agent_policy ALTER COLUMN enabled_tools SET DEFAULT ARRAY['cluster_summary','list_pods','describe_resource','list_events','pod_logs','propose_change','certificate_plan','ingress_plan','ingress_verify','domain_status','k3s_config_plan','node_config_status','node_config_request'];
NOTIFY pgrst,'reload schema';
COMMIT;
