\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS console.os_shell_request (
 user_id uuid NOT NULL, request_id uuid NOT NULL, command text NOT NULL,
 digest text NOT NULL, state text NOT NULL CHECK(state IN ('running','recorded','unknown')),
 result jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,request_id)
);
ALTER TABLE console.os_shell_request ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON console.os_shell_request FROM PUBLIC,anon,authenticated,opensphere_console_backend;
DROP POLICY IF EXISTS os_shell_backend ON console.os_shell_request;
CREATE POLICY os_shell_backend ON console.os_shell_request TO opensphere_console_backend USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON console.os_shell_request TO opensphere_console_backend;
CREATE OR REPLACE FUNCTION console.os_shell_claim(p_user uuid,p_request uuid,p_command text,p_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE r console.os_shell_request;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||p_request::text,40));
 SELECT * INTO r FROM console.os_shell_request WHERE user_id=p_user AND request_id=p_request;
 IF FOUND THEN
  IF r.digest<>p_digest OR r.command<>p_command THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF r.state='recorded' THEN RETURN jsonb_build_object('state','recorded','result',r.result); END IF;
  RETURN jsonb_build_object('state','unknown');
 END IF;
 INSERT INTO console.os_shell_request(user_id,request_id,command,digest,state) VALUES(p_user,p_request,p_command,p_digest,'running');
 RETURN jsonb_build_object('state','claimed');
END $$;
CREATE OR REPLACE FUNCTION console.os_shell_finish(p_user uuid,p_request uuid,p_digest text,p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=console,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF octet_length(p_result::text)>64000 THEN RAISE EXCEPTION 'receipt too large'; END IF;
 UPDATE console.os_shell_request SET state='recorded',result=p_result,updated_at=clock_timestamp()
 WHERE user_id=p_user AND request_id=p_request AND digest=p_digest AND state='running';
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
CREATE OR REPLACE FUNCTION console.os_shell_unknown(p_user uuid,p_request uuid)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=console,pg_temp AS $$
 UPDATE console.os_shell_request SET state='unknown',updated_at=clock_timestamp()
 WHERE user_id=p_user AND request_id=p_request AND state='running';
$$;
REVOKE ALL ON FUNCTION console.os_shell_claim(uuid,uuid,text,text),console.os_shell_finish(uuid,uuid,text,jsonb),console.os_shell_unknown(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION console.os_shell_claim(uuid,uuid,text,text),console.os_shell_finish(uuid,uuid,text,jsonb),console.os_shell_unknown(uuid,uuid) TO opensphere_console_backend;
NOTIFY pgrst,'reload schema';
COMMIT;
