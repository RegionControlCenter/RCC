\set ON_ERROR_STOP on

ALTER TABLE console.notification_channel DROP CONSTRAINT IF EXISTS notification_channel_provider_check;
ALTER TABLE console.notification_channel ADD CONSTRAINT notification_channel_provider_check
  CHECK (provider IN ('slack', 'discord', 'smtp', 'twilio', 'telegram'));

CREATE TABLE IF NOT EXISTS console.external_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES console.notification_channel(id) ON DELETE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  chat_id text NOT NULL CHECK (length(chat_id) BETWEEN 1 AND 80),
  sender_id text NOT NULL DEFAULT '' CHECK (length(sender_id) <= 80),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  provider_event_id text CHECK (provider_event_id IS NULL OR length(provider_event_id) <= 80),
  provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) <= 80),
  reply_to_id uuid REFERENCES console.external_message(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('received', 'pending', 'accepted', 'failed')),
  client_request_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (channel_id, provider_event_id)
);
CREATE INDEX IF NOT EXISTS external_message_channel_created_idx ON console.external_message (channel_id, created_at DESC);
ALTER TABLE console.external_message ENABLE ROW LEVEL SECURITY;
CREATE POLICY console_backend_external_message ON console.external_message FOR SELECT TO opensphere_console_backend USING (true);
CREATE POLICY dispatcher_external_message_select ON console.external_message FOR SELECT TO opensphere_notification_dispatcher USING (true);
CREATE POLICY dispatcher_external_message_insert ON console.external_message FOR INSERT TO opensphere_notification_dispatcher WITH CHECK (true);
CREATE POLICY dispatcher_external_message_update ON console.external_message FOR UPDATE TO opensphere_notification_dispatcher USING (true) WITH CHECK (true);
REVOKE ALL ON console.external_message FROM PUBLIC, anon, authenticated, opensphere_console_backend;
GRANT SELECT ON console.external_message TO opensphere_console_backend;
GRANT SELECT, INSERT, UPDATE ON console.external_message TO opensphere_notification_dispatcher;
