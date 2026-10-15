BEGIN;
-- R2D2's external transport is bound to a current RCC operator, never a bot
-- administrator or a model-selected user. Bot credentials live in a K8s Secret.
CREATE TABLE IF NOT EXISTS console.agent_telegram_connector (
  id smallint PRIMARY KEY CHECK (id = 1),
  bot_id text NOT NULL CHECK (bot_id ~ '^[1-9][0-9]{4,19}$'),
  username text NOT NULL CHECK (username ~ '^[A-Za-z0-9_]{5,32}$'),
  fingerprint text NOT NULL,
  allowed_senders text[] NOT NULL CHECK (cardinality(allowed_senders) BETWEEN 1 AND 10),
  enabled boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  updated_by uuid NOT NULL REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS console.agent_telegram_link (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  bot_id text NOT NULL,
  credential_revision integer NOT NULL,
  expires_at timestamptz NOT NULL,
  pending_sender_id text,
  pending_chat_id text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS console.agent_telegram_binding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bot_id text NOT NULL,
  sender_id text NOT NULL CHECK (sender_id ~ '^[1-9][0-9]{0,19}$'),
  chat_id text NOT NULL CHECK (chat_id = sender_id),
  credential_revision integer NOT NULL,
  session_id uuid REFERENCES console.agent_session(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_telegram_active_sender ON console.agent_telegram_binding(bot_id,sender_id) WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS agent_telegram_active_user ON console.agent_telegram_binding(user_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS console.agent_telegram_event (
  bot_id text NOT NULL,
  update_id bigint NOT NULL CHECK (update_id >= 0),
  message_id bigint NOT NULL CHECK (message_id > 0),
  binding_id uuid NOT NULL REFERENCES console.agent_telegram_binding(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL UNIQUE,
  input_session_id uuid,
  text_digest text NOT NULL CHECK (text_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(bot_id,update_id)
);
CREATE INDEX IF NOT EXISTS agent_telegram_event_retention ON console.agent_telegram_event(created_at);
ALTER TABLE console.agent_telegram_connector ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_telegram_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_telegram_binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE console.agent_telegram_event ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON console.agent_telegram_connector,console.agent_telegram_link,console.agent_telegram_binding,console.agent_telegram_event FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON console.agent_telegram_connector,console.agent_telegram_link,console.agent_telegram_binding,console.agent_telegram_event TO opensphere_console_backend;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['agent_telegram_connector','agent_telegram_link','agent_telegram_binding','agent_telegram_event'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS console_backend_%1$s ON console.%1$I',t);
    EXECUTE format('CREATE POLICY console_backend_%1$s ON console.%1$I FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true)',t);
  END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
