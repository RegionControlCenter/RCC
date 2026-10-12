\set ON_ERROR_STOP on
-- Add the new read-only tool only to the prior full standard catalog.
-- Deliberately restricted/custom tool policies are not widened.
UPDATE console.agent_policy SET enabled_tools=array_append(enabled_tools,'pod_metrics'),updated_at=clock_timestamp()
WHERE enabled_tools @> ARRAY['certificate_plan','cluster_summary','deployment_restart_plan','deployment_restart_request','deployment_verify','describe_resource','domain_status','host_journal_request','host_metrics','ingress_plan','ingress_verify','k3s_config_plan','list_events','list_pods','manual_read','manual_search','node_config_request','node_config_status','pod_logs','propose_change','request_status']::text[]
AND NOT ('pod_metrics'=ANY(enabled_tools));
ALTER TABLE console.agent_policy ALTER COLUMN enabled_tools SET DEFAULT ARRAY['cluster_summary','list_pods','describe_resource','list_events','pod_logs','pod_metrics','propose_change','certificate_plan','ingress_plan','ingress_verify','domain_status','k3s_config_plan','node_config_status','node_config_request','request_status','host_metrics','manual_search','manual_read','host_journal_request','deployment_restart_plan','deployment_verify','deployment_restart_request'];
