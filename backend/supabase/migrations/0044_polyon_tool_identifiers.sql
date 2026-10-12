\set ON_ERROR_STOP on
BEGIN;
-- k3s_config_plan contains a digit. Keep names bounded and reject punctuation.
ALTER TABLE console.agent_tool_call DROP CONSTRAINT IF EXISTS agent_tool_call_tool_check;
ALTER TABLE console.agent_tool_call ADD CONSTRAINT agent_tool_call_tool_check CHECK(tool ~ '^[a-z][a-z0-9_]{1,39}$');
NOTIFY pgrst,'reload schema';
COMMIT;
