-- RCC purpose-specific credentials. This table contains metadata/fingerprints
-- only; each credential remains a separate, RCC-owned Kubernetes Secret.
BEGIN;
ALTER TABLE console.agent_policy
  ADD COLUMN IF NOT EXISTS llm_profiles jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS llm_routes jsonb NOT NULL DEFAULT '{"primary":"legacy"}'::jsonb;

CREATE OR REPLACE FUNCTION console.agent_key_profiles_valid(profiles jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE p jsonb; seen text[] := '{}';
BEGIN
  IF jsonb_typeof(profiles) <> 'array' OR jsonb_array_length(profiles) > 16 THEN RETURN false; END IF;
  FOR p IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF jsonb_typeof(p) <> 'object'
      OR (p - ARRAY['id','label','kind','provider','api','baseUrl','model','fallbacks','catalog','allowedModels','fingerprint','updatedAt','updatedBy']) <> '{}'::jsonb
      OR NOT (p ?& ARRAY['id','label','kind','provider','api','baseUrl','model','fingerprint'])
      OR coalesce(p->>'id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR p->>'id' = ANY(seen)
      OR length(coalesce(p->>'label','')) NOT BETWEEN 1 AND 80
      OR p->>'kind' NOT IN ('language','embedding','decision')
      OR coalesce(p->>'provider','') !~ '^[a-z][a-z0-9-]{0,31}$'
      OR coalesce(p->>'baseUrl','') !~ '^https://[^/@?#\s]+(/[^?#\s]*)?$'
      OR coalesce(p->>'model','') !~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$'
      OR (p->>'fingerprint' IS NOT NULL AND p->>'fingerprint' !~ '^sha256:[0-9a-f]{16}$')
      OR (p->>'kind' = 'language' AND p->>'api' NOT IN ('openai-responses','openai-completions','anthropic-messages','google-generative-ai'))
      OR (p->>'kind' = 'embedding' AND p->>'api' NOT IN ('openai-embeddings','google-embeddings'))
      OR (p->>'kind' = 'decision' AND (p->>'api' <> 'typesafe-systemone' OR p->>'provider' <> 'typesafe'))
      THEN RETURN false; END IF;
    seen := array_append(seen,p->>'id');
  END LOOP;
  RETURN true;
END $$;
CREATE OR REPLACE FUNCTION console.agent_key_routes_valid(routes jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
 SELECT jsonb_typeof(routes) = 'object'
   AND NOT (routes ? 'primary' AND routes->>'primary' IS NULL)
   AND (routes - ARRAY['primary','coding','embedding','judgment','utility']) = '{}'::jsonb
   AND coalesce(routes->>'primary','legacy') <> ''
   AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(routes) p WHERE p.value IS NOT NULL AND p.value <> 'legacy' AND p.value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
$$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='agent_policy_key_profiles_valid') THEN
  ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_key_profiles_valid CHECK (console.agent_key_profiles_valid(llm_profiles));
  UPDATE console.agent_policy SET enabled_tools = ARRAY(SELECT DISTINCT unnest(enabled_tools || ARRAY['coding_task','decision_evaluate']));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='agent_policy_key_routes_valid') THEN
  ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_key_routes_valid CHECK (console.agent_key_routes_valid(llm_routes));
 END IF;
END $$;
-- The two specialist tools are usable only after their role has a configured
-- credential, and remain separately disableable in the existing tool policy.
COMMENT ON COLUMN console.agent_policy.llm_profiles IS 'Named key metadata only; no credentials. Legacy singleton key remains compatible.';
COMMENT ON COLUMN console.agent_policy.llm_routes IS 'Key profile IDs by purpose: primary, coding, utility, embedding, judgment. Coding/judgment never borrow another role; unset embedding keeps the local index. Native utility may fall back to primary.';
NOTIFY pgrst, 'reload schema';
COMMIT;
