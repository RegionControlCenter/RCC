\set ON_ERROR_STOP on
BEGIN;
UPDATE console.agent_policy SET enabled_tools=(SELECT ARRAY(SELECT DISTINCT unnest(enabled_tools||ARRAY['request_status','host_metrics','manual_search','manual_read','host_journal_request','deployment_restart_plan','deployment_verify','deployment_restart_request']) ORDER BY 1));
INSERT INTO console.consumer_contract(consumer_id,display_name,owner_kind,supabase_schemas,storage_buckets,gitea_repository,gitea_path,reconciler,observability_claim,status,metadata)
SELECT 'rcc-agent-workload','PolyON Bounded Deployment Restart','console-native',ARRAY['console','audit'],ARRAY[]::text[],gitea_repository,'rcc-agent-workload/','polyon-workload-reconciler','rcc-agent','Unknown','{"scope":"reviewed Deployment restart only, polyon-rcc-change"}'::jsonb FROM console.consumer_contract WHERE consumer_id='rcc-agent-k8s'
ON CONFLICT(consumer_id) DO UPDATE SET gitea_repository=EXCLUDED.gitea_repository;
ALTER TABLE console.agent_policy ALTER COLUMN enabled_tools SET DEFAULT ARRAY['cluster_summary','list_pods','describe_resource','list_events','pod_logs','propose_change','certificate_plan','ingress_plan','ingress_verify','domain_status','k3s_config_plan','node_config_status','node_config_request','request_status','host_metrics','manual_search','manual_read','host_journal_request','deployment_restart_plan','deployment_verify','deployment_restart_request'];
NOTIFY pgrst,'reload schema';
COMMIT;
