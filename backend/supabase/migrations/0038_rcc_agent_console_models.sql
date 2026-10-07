-- RCC AI agent: OpenClaw console config coverage — class-B model keys.
--
-- The editable system console (docs/design/OPENCLAW-CONFIG-COVERAGE.md) may change
-- the default model, the fallback chain and the RCC provider's model catalog.
-- Those keys are policy-validated (rcc/* only, optional allowlist) and mirrored
-- here so the RCC LLM page, the system gateway and every per-user gateway render
-- the same selection. agent_policy stays the single source for model selection;
-- the API key stays in the K8s Secret (SecretRef RCC_LLM_API_KEY).
-- Idempotent; applied by deploy/rcc/deploy-cc1.sh after 0037.

ALTER TABLE console.agent_policy
  ADD COLUMN IF NOT EXISTS llm_fallbacks text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS llm_catalog jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS llm_allowed_models text[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_llm_fallbacks_len') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_llm_fallbacks_len CHECK (coalesce(array_length(llm_fallbacks, 1), 0) <= 8);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_llm_catalog_array') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_llm_catalog_array CHECK (jsonb_typeof(llm_catalog) = 'array' AND jsonb_array_length(llm_catalog) <= 64);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_policy_llm_allowed_len') THEN
    ALTER TABLE console.agent_policy ADD CONSTRAINT agent_policy_llm_allowed_len CHECK (llm_allowed_models IS NULL OR array_length(llm_allowed_models, 1) <= 64);
  END IF;
END $$;

COMMENT ON COLUMN console.agent_policy.llm_fallbacks IS 'Fallback model ids on the RCC provider (console class B, mirrored from agents.defaults.model.fallbacks).';
COMMENT ON COLUMN console.agent_policy.llm_catalog IS 'RCC provider model catalog [{id,name,contextWindow,maxTokens,reasoning,input}] (console class B, mirrored from models.providers.rcc.models).';
COMMENT ON COLUMN console.agent_policy.llm_allowed_models IS 'Optional model allowlist for console model selection (NULL = any id on the RCC provider).';
