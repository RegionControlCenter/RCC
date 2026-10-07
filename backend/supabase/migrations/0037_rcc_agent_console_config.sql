-- RCC AI agent: editable OpenClaw console (system gateway) — configuration revisions.
--
-- Single source of truth (see docs/manual/RCC-AI-AGENT.md "OpenClaw 콘솔 편집"):
--   * RCC-locked keys (gateway/auth/trusted-proxy, MCP target/token, tools and
--     security policy, plugins, channels, update, cron, secrets, LLM provider,
--     model) come from RCC (agent_policy + K8s Secret polyon-agent-llm via
--     SecretRef) and are re-applied on every gateway start.
--   * Editable keys (agents.* identity/thinking/skills/memory, ui, messages,
--     persona files) live in the system gateway's persisted openclaw.json
--     (PVC rcc-system-agent-home). Every successful console change is mirrored
--     here: who, when, method, diff (credential-shaped values redacted) and
--     the resulting redacted config snapshot. Per-user gateways inherit agent
--     defaults and persona files from the latest snapshot.
--   * Rejected (policy) attempts are recorded too (result = 'denied').
-- Idempotent; applied by deploy/rcc/deploy-cc1.sh after 0036.

CREATE TABLE IF NOT EXISTS console.agent_config_revision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway text NOT NULL CHECK (gateway IN ('system', 'me')),
  actor_id uuid,
  method text NOT NULL CHECK (length(method) BETWEEN 1 AND 80),
  result text NOT NULL CHECK (result IN ('ok', 'failed', 'denied')),
  changed_paths text[] NOT NULL DEFAULT '{}',
  diff jsonb NOT NULL DEFAULT '[]'::jsonb,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_snapshot jsonb,
  message text CHECK (message IS NULL OR length(message) <= 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_config_revision_created_idx ON console.agent_config_revision (gateway, created_at DESC);
COMMENT ON TABLE console.agent_config_revision IS
  'Audited OpenClaw console configuration changes (system gateway). Secrets are redacted before insert.';

ALTER TABLE console.agent_config_revision ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS console_backend_agent_config_revision ON console.agent_config_revision;
CREATE POLICY console_backend_agent_config_revision ON console.agent_config_revision
  FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
REVOKE ALL ON console.agent_config_revision FROM PUBLIC, anon, authenticated;
-- Append-only for the backend: no UPDATE/DELETE (audit evidence).
GRANT SELECT, INSERT ON console.agent_config_revision TO opensphere_console_backend;
