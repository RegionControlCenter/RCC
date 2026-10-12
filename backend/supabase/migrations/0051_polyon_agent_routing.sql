-- R2D2 routing control plane. Additive; existing keys and approval rules stay authoritative.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE console.agent_policy ADD COLUMN IF NOT EXISTS routing_mode text NOT NULL DEFAULT 'off' CHECK(routing_mode IN ('off','shadow','enforce_read','enforce_proposal'));
ALTER TABLE console.agent_policy ADD COLUMN IF NOT EXISTS routing_version_id uuid;
ALTER TABLE console.agent_policy ADD COLUMN IF NOT EXISTS routing_users uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE console.agent_policy ADD COLUMN IF NOT EXISTS routing_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE console.agent_policy ADD COLUMN IF NOT EXISTS routing_validation jsonb;

CREATE TABLE IF NOT EXISTS console.agent_route_version (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), spec jsonb NOT NULL,
 content_digest text NOT NULL CHECK(content_digest ~ '^sha256:[0-9a-f]{64}$'),
 created_by uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(octet_length(spec::text)<=16000)
);
CREATE TABLE IF NOT EXISTS console.agent_route_policy (
 id smallint PRIMARY KEY CHECK(id=1), active_version_id uuid REFERENCES console.agent_route_version(id),
 mode text NOT NULL DEFAULT 'off' CHECK(mode IN ('off','shadow','enforce_read','enforce_proposal')),
 validated_version_id uuid REFERENCES console.agent_route_version(id), validation_summary jsonb,
 validations jsonb NOT NULL DEFAULT '{}',
 user_ids uuid[] NOT NULL DEFAULT '{}', revision bigint NOT NULL DEFAULT 0,
 updated_by uuid, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO console.agent_route_policy(id) VALUES(1) ON CONFLICT(id) DO NOTHING;
CREATE TABLE IF NOT EXISTS console.agent_route_run (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
 session_id uuid REFERENCES console.agent_session(id) ON DELETE SET NULL,
 message_id uuid REFERENCES console.agent_message(id) ON DELETE SET NULL,
 turn_id uuid, version_id uuid NOT NULL REFERENCES console.agent_route_version(id),
 mode text NOT NULL CHECK(mode IN ('shadow','enforce_read','enforce_proposal')),
 intent jsonb NOT NULL, input_digest text NOT NULL, state text NOT NULL DEFAULT 'evaluating',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(user_id,id), UNIQUE(user_id,turn_id,input_digest), CHECK(octet_length(intent::text)<=8000),
 CHECK(state IN ('evaluating','shadow','ready','clarify','hold','awaiting_auth','observed','proposed','failed','unknown','cancelled'))
);
CREATE INDEX IF NOT EXISTS agent_route_run_session_idx ON console.agent_route_run(user_id,session_id,created_at);
CREATE TABLE IF NOT EXISTS console.agent_route_decision (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, run_id uuid NOT NULL,
 version_id uuid NOT NULL REFERENCES console.agent_route_version(id),
 input_digest text NOT NULL, evidence jsonb NOT NULL DEFAULT '[]',
 choice text NOT NULL, confidence double precision, model text, requested_model text,
 answer jsonb NOT NULL DEFAULT '{}', duration_ms integer NOT NULL, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(user_id,id),
 FOREIGN KEY(user_id,run_id) REFERENCES console.agent_route_run(user_id,id) ON DELETE CASCADE,
 CHECK(octet_length(evidence::text)<=16000), CHECK(octet_length(answer::text)<=16000),
 CHECK(confidence IS NULL OR confidence BETWEEN 0 AND 1), CHECK(duration_ms>=0)
);
CREATE TABLE IF NOT EXISTS console.agent_route_step (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, run_id uuid NOT NULL, decision_id uuid NOT NULL,
 position integer NOT NULL CHECK(position BETWEEN 0 AND 7), command text NOT NULL,
 arguments jsonb NOT NULL, request_id uuid NOT NULL DEFAULT gen_random_uuid(),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','recorded','awaiting_auth','unknown','cancelled')),
 result jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(user_id,run_id) REFERENCES console.agent_route_run(user_id,id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,decision_id) REFERENCES console.agent_route_decision(user_id,id) ON DELETE CASCADE,
 UNIQUE(user_id,id), UNIQUE(run_id,position), UNIQUE(user_id,request_id),
 CHECK(octet_length(arguments::text)<=8000), CHECK(result IS NULL OR octet_length(result::text)<=64000)
);

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['agent_route_policy','agent_route_version','agent_route_run','agent_route_decision','agent_route_step'] LOOP
  EXECUTE format('ALTER TABLE console.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON console.%I FROM PUBLIC,anon,authenticated,opensphere_console_backend',t);
  EXECUTE format('DROP POLICY IF EXISTS route_backend ON console.%I',t);
  EXECUTE format('CREATE POLICY route_backend ON console.%I TO opensphere_console_backend USING(true) WITH CHECK(true)',t);
  EXECUTE format('GRANT SELECT,INSERT ON console.%I TO opensphere_console_backend',t);
 END LOOP;
END $$;
GRANT UPDATE ON console.agent_route_policy,console.agent_route_run,console.agent_route_step TO opensphere_console_backend;
-- Only the backend reads these rows: all user-path queries explicitly bind the verified subject.
CREATE OR REPLACE FUNCTION console.agent_route_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=console,pg_temp AS $$
BEGIN RAISE EXCEPTION 'published routing versions and decisions are immutable'; END $$;
DROP TRIGGER IF EXISTS route_version_immutable ON console.agent_route_version;
CREATE TRIGGER route_version_immutable BEFORE UPDATE OR DELETE ON console.agent_route_version FOR EACH ROW EXECUTE FUNCTION console.agent_route_immutable();
-- Decisions need no UPDATE permission. Retention may delete only expired owner-scoped runs.

CREATE OR REPLACE FUNCTION console.agent_route_activate(p_actor uuid,p_mode text,p_users uuid[],p_version uuid,p_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE p console.agent_route_policy;
BEGIN
 SELECT * INTO p FROM console.agent_route_policy WHERE id=1 FOR UPDATE;
 IF NOT FOUND OR p.revision<>p_revision THEN RAISE EXCEPTION 'routing policy revision changed'; END IF;
 IF p_mode NOT IN ('off','shadow','enforce_read','enforce_proposal') THEN RAISE EXCEPTION 'invalid routing mode'; END IF;
 IF p_mode<>'off' AND NOT EXISTS(SELECT 1 FROM console.agent_route_version WHERE id=p_version) THEN RAISE EXCEPTION 'routing version missing'; END IF;
 IF p_mode IN ('enforce_read','enforce_proposal') AND NOT coalesce((p.validations->p_version::text->>'passed')::boolean,false) THEN RAISE EXCEPTION 'validate this routing version before enforcement'; END IF;
 IF cardinality(p_users)>128 THEN RAISE EXCEPTION 'routing audience too large'; END IF;
 UPDATE console.agent_route_policy SET active_version_id=p_version,mode=p_mode,user_ids=coalesce(p_users,'{}'),revision=revision+1,validation_summary=validations->p_version::text,updated_by=p_actor,updated_at=clock_timestamp() WHERE id=1 RETURNING * INTO p;
 UPDATE console.agent_policy SET routing_mode=p.mode,routing_version_id=p.active_version_id,routing_users=p.user_ids,routing_revision=p.revision,routing_validation=p.validation_summary WHERE id=1;
 RETURN to_jsonb(p);
END $$;

CREATE OR REPLACE FUNCTION console.agent_route_mark_validated(p_actor uuid,p_version uuid,p_summary jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE p console.agent_route_policy;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM console.agent_route_version WHERE id=p_version) OR p_summary->>'schema' IS DISTINCT FROM 'r2d2.routing.validation/v1' OR octet_length(p_summary::text)>16000 THEN RAISE EXCEPTION 'invalid routing verification'; END IF;
 SELECT * INTO p FROM console.agent_route_policy WHERE id=1 FOR UPDATE;
 UPDATE console.agent_route_policy SET validated_version_id=p_version,
 validations=(SELECT jsonb_object_agg(x.key,x.value) FROM (SELECT key,value FROM jsonb_each(p.validations||jsonb_build_object(p_version::text,p_summary)) ORDER BY (key=p_version::text OR key=p.active_version_id::text) DESC NULLS LAST,value->>'checkedAt' DESC LIMIT 20) x),
 updated_by=p_actor,updated_at=clock_timestamp() WHERE id=1 RETURNING * INTO p;
 -- A draft verification must not invalidate the live version's proof.
 IF p.active_version_id=p_version THEN
  UPDATE console.agent_route_policy SET validation_summary=p_summary WHERE id=1;
  UPDATE console.agent_policy SET routing_validation=p_summary WHERE id=1;
 END IF;
 RETURN to_jsonb(p);
END $$;

CREATE OR REPLACE FUNCTION console.agent_route_claim_step(p_user uuid,p_step uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE s console.agent_route_step;
BEGIN
 SELECT * INTO s FROM console.agent_route_step WHERE user_id=p_user AND id=p_step FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','missing'); END IF;
 IF s.state='recorded' THEN RETURN jsonb_build_object('state','recorded','result',s.result); END IF;
 IF s.state NOT IN ('pending','awaiting_auth') THEN RETURN jsonb_build_object('state','unknown'); END IF;
 IF EXISTS(SELECT 1 FROM console.agent_route_step WHERE run_id=s.run_id AND position<s.position AND state<>'recorded') THEN RETURN jsonb_build_object('state','not-ready'); END IF;
 UPDATE console.agent_route_step SET state='running',updated_at=clock_timestamp() WHERE id=s.id;
 RETURN jsonb_build_object('state','claimed');
END $$;
CREATE OR REPLACE FUNCTION console.agent_route_finish_step(p_user uuid,p_step uuid,p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF octet_length(p_result::text)>64000 THEN RAISE EXCEPTION 'routing receipt too large'; END IF;
 UPDATE console.agent_route_step SET state='recorded',result=p_result,updated_at=clock_timestamp() WHERE user_id=p_user AND id=p_step AND state='running';
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
CREATE OR REPLACE FUNCTION console.agent_route_purge()
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE n integer;
BEGIN
 -- Retain pending/uncertain work; proposal/audit receipts remain in the existing change-control records.
 DELETE FROM console.agent_route_run r USING console.agent_policy p
 WHERE p.id=1 AND r.state IN ('shadow','clarify','hold','observed','proposed','failed','cancelled')
 AND r.updated_at<clock_timestamp()-make_interval(days=>least(p.max_retention_days,coalesce((SELECT retention_days FROM console.agent_user_setting WHERE user_id=r.user_id),p.default_retention_days)));
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
GRANT DELETE ON console.agent_route_run,console.agent_route_decision,console.agent_route_step TO opensphere_console_backend;
REVOKE ALL ON FUNCTION console.agent_route_activate(uuid,text,uuid[],uuid,bigint),console.agent_route_claim_step(uuid,uuid),console.agent_route_finish_step(uuid,uuid,jsonb),console.agent_route_purge() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION console.agent_route_mark_validated(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION console.agent_route_mark_validated(uuid,uuid,jsonb) TO opensphere_console_backend;
GRANT EXECUTE ON FUNCTION console.agent_route_activate(uuid,text,uuid[],uuid,bigint),console.agent_route_claim_step(uuid,uuid),console.agent_route_finish_step(uuid,uuid,jsonb),console.agent_route_purge() TO opensphere_console_backend;
NOTIFY pgrst,'reload schema';
COMMIT;
