-- RCC AI agent (OpenClaw, per-user isolated).
--
-- Supabase is the system of record for the agent plane. Gateways run on an
-- emptyDir and keep nothing that outlives a runtime scale-to-zero, so every
-- conversation, tool-call evidence item, change proposal, usage figure and
-- audit event lives here, under RLS, and is subject to the retention purge.
--
--   * per-user rows: user_id is the Supabase auth subject; `authenticated`
--     callers can only ever SELECT their own rows (user_id = auth.uid())
--   * the Console Backend (opensphere_console_backend, NOBYPASSRLS) is the only
--     writer and always filters by the authenticated actor on user paths
--   * the LLM API key is NEVER stored here: agent_policy only carries the
--     provider metadata and a non-reversible fingerprint; the key itself lives
--     in the Kubernetes Secret polyon-rcc-agent/polyon-agent-llm
--   * agent_audit_event is append-only
--   * console.agent_purge_expired() enforces per-user retention (bounded by the
--     administrator default/max); proposals survive purge with their session
--     link cleared because they are part of the change-control record
--
-- Optional psql variable: agent_gitea_repository (org/repo of the change-
-- control repository, e.g. polyon/cc1-config). The whole migration is
-- idempotent.

\set ON_ERROR_STOP on
\if :{?agent_gitea_repository}
\else
  \set agent_gitea_repository 'opensphere/platform-declarations'
\endif
SELECT set_config('rcc.agent_gitea_repository', :'agent_gitea_repository', false);

-- ── permissions ──────────────────────────────────────────────────────────────
INSERT INTO console.permission (code, risk_level) VALUES
  ('console.agent.use', 'medium'),
  ('console.agent.admin', 'high'),
  ('console.agent.approve', 'high')
ON CONFLICT (code) DO UPDATE SET risk_level = EXCLUDED.risk_level;

INSERT INTO console.role_permission (role_id, permission_id)
SELECT r.id, p.id FROM console.role r CROSS JOIN console.permission p
WHERE r.code = 'console-admins'
  AND p.code IN ('console.agent.use', 'console.agent.admin', 'console.agent.approve')
ON CONFLICT DO NOTHING;

-- Operators may converse with the agent (read-only tools + proposals that still
-- need a second person). Administration and approval stay with administrators.
INSERT INTO console.role_permission (role_id, permission_id)
SELECT r.id, p.id FROM console.role r JOIN console.permission p ON p.code = 'console.agent.use'
WHERE r.code = 'console-operators'
ON CONFLICT DO NOTHING;

-- ── policy (singleton) ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS console.agent_policy (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT true,
  default_retention_days integer NOT NULL DEFAULT 30 CHECK (default_retention_days BETWEEN 1 AND 3650),
  max_retention_days integer NOT NULL DEFAULT 90 CHECK (max_retention_days BETWEEN 1 AND 3650),
  idle_minutes integer NOT NULL DEFAULT 30 CHECK (idle_minutes BETWEEN 5 AND 1440),
  enabled_tools text[] NOT NULL DEFAULT ARRAY['cluster_summary','list_pods','describe_resource','list_events','pod_logs','propose_change'],
  llm_provider text CHECK (llm_provider IS NULL OR llm_provider ~ '^[a-z0-9-]{2,40}$'),
  llm_api text CHECK (llm_api IS NULL OR llm_api IN ('openai-responses','openai-completions','anthropic-messages','google-generative-ai')),
  llm_base_url text CHECK (llm_base_url IS NULL OR llm_base_url ~ '^https://[^/@?#\s]+(/[^?#\s]*)?$'),
  llm_model text CHECK (llm_model IS NULL OR length(llm_model) BETWEEN 1 AND 128),
  llm_key_fingerprint text CHECK (llm_key_fingerprint IS NULL OR llm_key_fingerprint ~ '^sha256:[0-9a-f]{16}$'),
  llm_revision integer NOT NULL DEFAULT 0,
  llm_updated_by uuid,
  llm_updated_at timestamptz,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (default_retention_days <= max_retention_days)
);
INSERT INTO console.agent_policy (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
COMMENT ON TABLE console.agent_policy IS
  'RCC AI agent policy. Holds LLM provider metadata and key fingerprint only; the key is in a Kubernetes Secret.';

-- ── per-user settings ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS console.agent_user_setting (
  user_id uuid PRIMARY KEY,
  retention_days integer CHECK (retention_days IS NULL OR retention_days BETWEEN 1 AND 3650),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS console.agent_runtime (
  user_id uuid PRIMARY KEY,
  user_hash text NOT NULL UNIQUE CHECK (user_hash ~ '^[0-9a-f]{20}$'),
  state text NOT NULL DEFAULT 'absent' CHECK (state IN ('absent','starting','ready','stopped','failed')),
  config_digest text,
  last_started_at timestamptz,
  last_active_at timestamptz,
  last_stopped_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ── conversations ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS console.agent_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  message_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_message_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_session_user_idx ON console.agent_session (user_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS console.agent_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES console.agent_session(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL CHECK (length(content) <= 64000),
  status text NOT NULL DEFAULT 'complete' CHECK (status IN ('pending','complete','error','aborted')),
  model text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_message_session_idx ON console.agent_message (session_id, created_at);

-- Evidence: every read-only MCP tool call made during a turn.
CREATE TABLE IF NOT EXISTS console.agent_tool_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES console.agent_session(id) ON DELETE CASCADE,
  message_id uuid REFERENCES console.agent_message(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  tool text NOT NULL CHECK (tool ~ '^[a-z_]{2,40}$'),
  arguments jsonb NOT NULL DEFAULT '{}'::jsonb,
  ok boolean NOT NULL,
  result_digest text,
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_tool_call_session_idx ON console.agent_tool_call (session_id, created_at);

-- Proposals: the agent's only write path (a Gitea PR in change control).
CREATE TABLE IF NOT EXISTS console.agent_proposal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  session_id uuid REFERENCES console.agent_session(id) ON DELETE SET NULL,
  message_id uuid REFERENCES console.agent_message(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 180),
  reason text NOT NULL CHECK (length(reason) BETWEEN 8 AND 2000),
  operation text NOT NULL CHECK (operation IN ('apply','delete','scale','restart','set-image')),
  kind text NOT NULL,
  namespace text,
  name text NOT NULL,
  change_request_id uuid,
  pull_number integer,
  pull_url text,
  status text NOT NULL DEFAULT 'submitting' CHECK (status IN ('submitting','proposed','failed','merged','closed')),
  error text CHECK (error IS NULL OR length(error) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_proposal_user_idx ON console.agent_proposal (user_id, created_at DESC);

-- Usage carries no content and is kept after conversation purge.
CREATE TABLE IF NOT EXISTS console.agent_usage (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL,
  session_id uuid REFERENCES console.agent_session(id) ON DELETE SET NULL,
  model text,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_usage_created_idx ON console.agent_usage (created_at DESC);

CREATE TABLE IF NOT EXISTS console.agent_audit_event (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid,
  actor_kind text NOT NULL DEFAULT 'human' CHECK (actor_kind IN ('human','agent','system')),
  subject_id uuid,
  action text NOT NULL CHECK (action ~ '^agent\.[a-z0-9_.-]{2,80}$'),
  target text NOT NULL DEFAULT '' CHECK (length(target) <= 300),
  result text NOT NULL CHECK (result IN ('ok','denied','failed')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS agent_audit_event_at_idx ON console.agent_audit_event (at DESC);

CREATE OR REPLACE FUNCTION console.agent_audit_event_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'console.agent_audit_event is append-only';
END;
$$;
DROP TRIGGER IF EXISTS agent_audit_event_append_only ON console.agent_audit_event;
CREATE TRIGGER agent_audit_event_append_only
  BEFORE UPDATE OR DELETE ON console.agent_audit_event
  FOR EACH ROW EXECUTE FUNCTION console.agent_audit_event_append_only();
ALTER TABLE console.agent_audit_event ENABLE ALWAYS TRIGGER agent_audit_event_append_only;

-- ── RLS ──────────────────────────────────────────────────────────────────────
ALTER TABLE console.agent_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_user_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_tool_call ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_proposal ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_audit_event ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_policy','agent_user_setting','agent_runtime','agent_session','agent_message',
                           'agent_tool_call','agent_proposal','agent_usage'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS console_backend_%1$s ON console.%1$I', t);
    EXECUTE format('CREATE POLICY console_backend_%1$s ON console.%1$I FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- Owner-only read for end-user sessions (defence in depth; the browser does
  -- not query PostgREST directly in RCC, but the policy is the contract).
  FOREACH t IN ARRAY ARRAY['agent_user_setting','agent_runtime','agent_session','agent_message',
                           'agent_tool_call','agent_proposal','agent_usage'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %1$s_owner_read ON console.%1$I', t);
    EXECUTE format('CREATE POLICY %1$s_owner_read ON console.%1$I FOR SELECT TO authenticated USING (user_id = auth.uid())', t);
  END LOOP;
END
$$;
DROP POLICY IF EXISTS console_backend_agent_audit_select ON console.agent_audit_event;
CREATE POLICY console_backend_agent_audit_select ON console.agent_audit_event FOR SELECT TO opensphere_console_backend USING (true);
DROP POLICY IF EXISTS console_backend_agent_audit_insert ON console.agent_audit_event;
CREATE POLICY console_backend_agent_audit_insert ON console.agent_audit_event FOR INSERT TO opensphere_console_backend WITH CHECK (true);

REVOKE ALL ON console.agent_policy, console.agent_user_setting, console.agent_runtime, console.agent_session,
  console.agent_message, console.agent_tool_call, console.agent_proposal, console.agent_usage,
  console.agent_audit_event FROM PUBLIC, anon, authenticated;
GRANT SELECT ON console.agent_user_setting, console.agent_runtime, console.agent_session, console.agent_message,
  console.agent_tool_call, console.agent_proposal, console.agent_usage TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON console.agent_policy, console.agent_user_setting, console.agent_runtime,
  console.agent_session, console.agent_message, console.agent_tool_call, console.agent_proposal,
  console.agent_usage TO opensphere_console_backend;
REVOKE DELETE ON console.agent_policy FROM opensphere_console_backend;
GRANT SELECT, INSERT ON console.agent_audit_event TO opensphere_console_backend;
REVOKE UPDATE, DELETE, TRUNCATE ON console.agent_audit_event FROM opensphere_console_backend;
GRANT USAGE, SELECT ON SEQUENCE console.agent_usage_id_seq, console.agent_audit_event_id_seq TO opensphere_console_backend;

-- ── retention ────────────────────────────────────────────────────────────────
-- Effective retention for a user = least(user setting or admin default, admin max).
CREATE OR REPLACE FUNCTION console.agent_effective_retention_days(p_user uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path = console, pg_temp AS $$
  SELECT least(coalesce(s.retention_days, p.default_retention_days), p.max_retention_days)
  FROM console.agent_policy p
  LEFT JOIN console.agent_user_setting s ON s.user_id = p_user
  WHERE p.id = 1
$$;

CREATE OR REPLACE FUNCTION console.agent_purge_expired()
RETURNS TABLE (sessions_deleted integer, users_affected integer)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = console, pg_temp AS $$
DECLARE
  v_sessions integer;
  v_users integer;
BEGIN
  WITH policy AS (
    SELECT default_retention_days, max_retention_days FROM console.agent_policy WHERE id = 1
  ), doomed AS (
    SELECT s.id, s.user_id
    FROM console.agent_session s
    CROSS JOIN policy p
    LEFT JOIN console.agent_user_setting u ON u.user_id = s.user_id
    WHERE s.last_message_at < clock_timestamp()
      - make_interval(days => least(coalesce(u.retention_days, p.default_retention_days), p.max_retention_days))
  ), deleted AS (
    DELETE FROM console.agent_session s USING doomed d WHERE s.id = d.id RETURNING s.user_id
  )
  SELECT count(*)::integer, count(DISTINCT user_id)::integer INTO v_sessions, v_users FROM deleted;
  INSERT INTO console.agent_audit_event (actor_kind, action, target, result, detail)
  VALUES ('system', 'agent.retention.purge', 'console.agent_session', 'ok',
          jsonb_build_object('sessionsDeleted', v_sessions, 'usersAffected', v_users));
  RETURN QUERY SELECT v_sessions, v_users;
END;
$$;
REVOKE ALL ON FUNCTION console.agent_purge_expired() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION console.agent_purge_expired() TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.agent_effective_retention_days(uuid) TO opensphere_console_backend;

-- ── change-control consumer (only where the governed change tables exist) ─────
DO $$
BEGIN
  IF to_regclass('console.consumer_contract') IS NOT NULL THEN
    INSERT INTO console.consumer_contract (
      consumer_id, display_name, owner_kind, supabase_schemas, storage_buckets,
      gitea_repository, gitea_path, reconciler, observability_claim, status, metadata
    ) VALUES (
      'rcc-agent-k8s', 'RCC AI Agent Kubernetes Proposals', 'console-native', ARRAY['console','audit'], ARRAY[]::text[],
      current_setting('rcc.agent_gitea_repository'), 'rcc-agent-k8s/', 'opensphere-declaration-reconciler',
      'rcc-agent', 'Unknown',
      '{"authority":"Agent proposes; two people approve in Gitea; the existing reconciler applies","contract":"polyon.rcc.agent-proposal/v1"}'::jsonb
    )
    ON CONFLICT (consumer_id) DO UPDATE SET gitea_repository = EXCLUDED.gitea_repository, metadata = EXCLUDED.metadata;
  ELSE
    RAISE NOTICE 'console.consumer_contract absent: agent proposals will answer 503 until change-control tables are installed';
  END IF;
END
$$;
