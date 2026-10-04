-- RCC AI agent PHASE 1: skills pack policy, system agent schedule, system reports.
--
--   * agent_policy.enabled_skills: RCC ops skills visible to gateways (subset of
--     the repository skills pack; the backend validates names)
--   * agent_policy.system_*: the always-on RCC system agent (rcc-system-agent)
--     schedule and model. It is read-only (no propose_change).
--   * agent_system_report: scheduled/manual health check results. Admin-only via
--     the Console Backend; never visible to `authenticated`. Not user content.
-- Idempotent; applied by deploy/rcc/deploy-cc1.sh after 0035.

ALTER TABLE console.agent_policy
  ADD COLUMN IF NOT EXISTS enabled_skills text[] NOT NULL
    DEFAULT ARRAY['rcc-architecture','rcc-health-check','rcc-pod-failure','rcc-cert-disk-backup','rcc-post-deploy-verify','rcc-rollback-proposal'],
  ADD COLUMN IF NOT EXISTS system_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS system_interval_minutes integer NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS system_model text,
  ADD COLUMN IF NOT EXISTS system_report_retention_days integer NOT NULL DEFAULT 90;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_system_interval_check') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_system_interval_check CHECK (system_interval_minutes BETWEEN 15 AND 1440);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_system_model_check') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_system_model_check CHECK (system_model IS NULL OR length(system_model) BETWEEN 1 AND 128);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_system_retention_check') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_system_retention_check CHECK (system_report_retention_days BETWEEN 7 AND 365);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS console.agent_system_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  requested_by uuid,
  status text NOT NULL CHECK (status IN ('running', 'ok', 'warn', 'critical', 'failed')),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 2000),
  findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  report text NOT NULL DEFAULT '' CHECK (length(report) <= 64000),
  model text,
  session_id uuid REFERENCES console.agent_session(id) ON DELETE SET NULL,
  tool_calls integer NOT NULL DEFAULT 0,
  duration_ms integer,
  notified boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS agent_system_report_started_idx ON console.agent_system_report (started_at DESC);
COMMENT ON TABLE console.agent_system_report IS
  'RCC system agent health check reports (admin-only operational evidence, not user conversation content).';

ALTER TABLE console.agent_system_report ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS console_backend_agent_system_report ON console.agent_system_report;
CREATE POLICY console_backend_agent_system_report ON console.agent_system_report
  FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
REVOKE ALL ON console.agent_system_report FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON console.agent_system_report TO opensphere_console_backend;
