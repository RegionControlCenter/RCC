-- PolyON internal OpenClaw continuity. Existing authentication/RLS stays authoritative.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE console.agent_session ADD COLUMN IF NOT EXISTS native_started boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS console.agent_turn (
 id uuid PRIMARY KEY, user_id uuid NOT NULL, session_id uuid NOT NULL REFERENCES console.agent_session(id) ON DELETE CASCADE,
 message_id uuid REFERENCES console.agent_message(id) ON DELETE CASCADE,
 request_digest text NOT NULL, owner_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','complete','error','aborted','interrupted')),
 lease_until timestamptz NOT NULL DEFAULT clock_timestamp() + interval '45 seconds',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(user_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_turn_one_running_user ON console.agent_turn(user_id) WHERE status='running';
ALTER TABLE console.agent_turn ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_turn_backend ON console.agent_turn;
CREATE POLICY agent_turn_backend ON console.agent_turn TO opensphere_console_backend USING(true) WITH CHECK(true);
DROP POLICY IF EXISTS agent_turn_own ON console.agent_turn;
CREATE POLICY agent_turn_own ON console.agent_turn FOR SELECT TO authenticated USING(user_id=auth.uid());
REVOKE ALL ON console.agent_turn FROM PUBLIC,anon,authenticated;
GRANT SELECT ON console.agent_turn TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON console.agent_turn TO opensphere_console_backend;
CREATE OR REPLACE FUNCTION console.agent_recover_turns(p_user uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE n integer;
BEGIN
 WITH stale AS (UPDATE console.agent_turn SET status='interrupted',updated_at=clock_timestamp()
 WHERE user_id=p_user AND status='running' AND lease_until<clock_timestamp() RETURNING message_id)
 UPDATE console.agent_message SET status='aborted',content=CASE WHEN content='' THEN '실행 연결이 중단되었습니다. 결과를 확인한 후 이어서 요청해 주세요. 자동 재실행하지 않았습니다.' ELSE content END
 WHERE id IN (SELECT message_id FROM stale) AND status='pending';
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
CREATE OR REPLACE FUNCTION console.agent_claim_turn(p_user uuid,p_session uuid,p_request uuid,p_digest text,p_owner uuid,p_message text,p_model text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE s console.agent_session; t console.agent_turn; m uuid; um uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text,39));
 PERFORM console.agent_recover_turns(p_user);
 SELECT * INTO t FROM console.agent_turn WHERE id=p_request AND user_id=p_user;
 IF FOUND THEN
  IF t.request_digest<>p_digest THEN RETURN jsonb_build_object('conflict',true); END IF;
  RETURN jsonb_build_object('duplicate',true,'turn',to_jsonb(t));
 END IF;
 IF EXISTS(SELECT 1 FROM console.agent_turn WHERE user_id=p_user AND status='running') THEN RETURN jsonb_build_object('busy',true); END IF;
 IF p_session IS NULL THEN
  INSERT INTO console.agent_session(user_id,title) VALUES(p_user,left(p_message,80)) RETURNING * INTO s;
 ELSE
  SELECT * INTO s FROM console.agent_session WHERE id=p_session AND user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('missing',true); END IF;
 END IF;
 INSERT INTO console.agent_message(session_id,user_id,role,content) VALUES(s.id,p_user,'user',p_message) RETURNING id INTO um;
 INSERT INTO console.agent_message(session_id,user_id,role,content,status,model) VALUES(s.id,p_user,'assistant','','pending',p_model) RETURNING id INTO m;
 INSERT INTO console.agent_turn(id,user_id,session_id,message_id,request_digest,owner_id) VALUES(p_request,p_user,s.id,m,p_digest,p_owner) RETURNING * INTO t;
 UPDATE console.agent_session SET message_count=message_count+2,last_message_at=clock_timestamp() WHERE id=s.id;
 RETURN jsonb_build_object('turn',to_jsonb(t),'session',to_jsonb(s),'user_message_id',um);
END $$;
REVOKE ALL ON FUNCTION console.agent_recover_turns(uuid),console.agent_claim_turn(uuid,uuid,uuid,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION console.agent_recover_turns(uuid),console.agent_claim_turn(uuid,uuid,uuid,text,uuid,text,text) TO opensphere_console_backend;
CREATE OR REPLACE FUNCTION console.agent_finish_turn(p_user uuid,p_request uuid,p_owner uuid,p_status text,p_content text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE mid uuid;
BEGIN
 IF p_status NOT IN ('complete','error','aborted') THEN RAISE EXCEPTION 'invalid terminal status'; END IF;
 UPDATE console.agent_turn SET status=p_status,updated_at=clock_timestamp()
 WHERE id=p_request AND user_id=p_user AND owner_id=p_owner AND status='running' AND lease_until>=clock_timestamp() RETURNING message_id INTO mid;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE console.agent_message SET status=p_status,content=left(p_content,64000) WHERE id=mid AND user_id=p_user;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION console.agent_finish_turn(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION console.agent_finish_turn(uuid,uuid,uuid,text,text) TO opensphere_console_backend;
-- Native transcript deletion outbox survives the UI row retention purge.
CREATE TABLE IF NOT EXISTS console.agent_session_cleanup (
 session_id uuid PRIMARY KEY, user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE console.agent_session_cleanup ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_session_cleanup_backend ON console.agent_session_cleanup;
CREATE POLICY agent_session_cleanup_backend ON console.agent_session_cleanup TO opensphere_console_backend USING(true) WITH CHECK(true);
REVOKE ALL ON console.agent_session_cleanup FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON console.agent_session_cleanup TO opensphere_console_backend;
CREATE OR REPLACE FUNCTION console.agent_queue_native_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
BEGIN
 IF OLD.native_started THEN
  INSERT INTO console.agent_session_cleanup(session_id,user_id) VALUES(OLD.id,OLD.user_id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS agent_session_native_cleanup ON console.agent_session;
CREATE TRIGGER agent_session_native_cleanup BEFORE DELETE ON console.agent_session FOR EACH ROW EXECUTE FUNCTION console.agent_queue_native_cleanup();
NOTIFY pgrst,'reload schema';
COMMIT;
