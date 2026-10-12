'use strict';

// Metadata only. Credentials never enter this document or the policy table.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ROLES = Object.freeze({ primary: 'language', coding: 'language', utility: 'language', embedding: 'embedding', judgment: 'decision' });
const EXTRA_PRESETS = Object.freeze({
  'openai-embedding': { kind: 'embedding', provider: 'openai', api: 'openai-embeddings', baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small' },
  'google-embedding': { kind: 'embedding', provider: 'google', api: 'google-embeddings', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-embedding-001' },
  'mistral-embedding': { kind: 'embedding', provider: 'mistral', api: 'openai-embeddings', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-embed' },
  'openai-compatible-embedding': { kind: 'embedding', provider: 'openai-compatible', api: 'openai-embeddings', baseUrl: '', model: '' },
  'self-hosted-language': { kind: 'language', provider: 'openai-compatible', api: 'openai-completions', baseUrl: '', model: '', authMode: 'api-key' },
  'self-hosted-embedding': { kind: 'embedding', provider: 'openai-compatible', api: 'openai-embeddings', baseUrl: '', model: '', authMode: 'api-key' },
  'self-hosted-decision': { kind: 'decision', provider: 'openai-compatible', api: 'openai-decision', baseUrl: '', model: '', authMode: 'api-key' },
  typesafe: { kind: 'decision', provider: 'typesafe', api: 'typesafe-systemone', baseUrl: 'https://api.typesafe.ai/v1', model: 'jev-latest' },
});
const fail = msg => { throw { code: 400, msg }; };
function assertProfileId(id) { if (id !== 'legacy' && !ID.test(String(id))) fail('invalid key profile id'); return id; }
function envId(id) { assertProfileId(id); return id === 'legacy' ? 'RCC_LLM_API_KEY' : `RCC_LLM_KEY_${id.replaceAll('-', '').toUpperCase()}`; }
function secretName(id, legacyName = 'polyon-agent-llm') { assertProfileId(id); return id === 'legacy' ? legacyName : `${legacyName}-${id.replaceAll('-', '')}`; }
function envProfileId(env) {
  if (env === 'RCC_LLM_API_KEY') return 'legacy';
  const hex = /^RCC_LLM_KEY_([0-9A-F]{32})$/.exec(String(env))?.[1]?.toLowerCase();
  if (!hex) fail('invalid key environment reference');
  return assertProfileId(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
}
// Only the authenticated administration handler creates this grant. Callers
// cannot submit it, and changing a stored destination invalidates the grant.
// Existing operator-configured roots remain supported for older profiles.
function approvedCustomEndpoints(policy, configured = []) {
  const roots = new Set(configured);
  for (const p of Array.isArray(policy?.llm_profiles) ? policy.llm_profiles : []) {
    const grant = p?.endpointApproval;
    if (!ID.test(String(p?.id)) || p?.provider !== 'openai-compatible' || !grant || typeof grant !== 'object' || Array.isArray(grant)
      || Object.keys(grant).some(k => !['baseUrl', 'approvedBy', 'approvedAt'].includes(k))
      || grant.baseUrl !== p.baseUrl || typeof grant.approvedBy !== 'string' || !grant.approvedBy.trim()
      || typeof grant.approvedAt !== 'string' || !Number.isFinite(Date.parse(grant.approvedAt))) continue;
    try {
      const [root] = require('./agent-openclaw').parseCustomEndpoints([grant.baseUrl]);
      if (root === grant.baseUrl) roots.add(root);
    } catch { /* malformed historical metadata is not an approval */ }
  }
  return [...roots];
}
function validateProfile(body, allowedHosts, customEndpoints = []) {
  const label = String(body.label || '').trim();
  if (!label || label.length > 80 || /[\r\n\x00-\x1f]/.test(label)) fail('key label must be 1-80 characters');
  const kind = body.kind || 'language';
  if (!Object.values(ROLES).includes(kind)) fail('kind must be language, embedding or decision');
  const openclaw = require('./agent-openclaw');
  let llm;
  if (kind === 'language') llm = openclaw.validateLlmSettings(body, allowedHosts, customEndpoints);
  else {
    const api = String(body.api || '');
    if (!(kind === 'embedding' ? ['openai-embeddings', 'google-embeddings'] : ['typesafe-systemone', 'openai-decision']).includes(api)) fail('API format does not support this key kind');
    if (api === 'typesafe-systemone' && (body.provider !== 'typesafe' || !/^jev-(latest|[0-9]+\.[0-9]+\.[0-9]+)$/.test(String(body.model)))) fail('Jev transport requires TypeSafe Jev');
    if (api === 'openai-decision' && body.provider !== 'openai-compatible') fail('custom decision requires an OpenAI-compatible model');
    if (api === 'google-embeddings' && body.provider !== 'google') fail('Google embeddings require the Google provider');
    // Reuse RCC HTTPS/host/model validation without treating an embedding as a chat model.
    llm = openclaw.validateLlmSettings({ ...body, provider: 'openai-compatible', api: 'openai-completions' }, allowedHosts, body.provider === 'openai-compatible' ? customEndpoints : []);
    llm = { ...llm, provider: String(body.provider || 'openai-compatible'), api };
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(llm.provider)) fail('invalid provider id');
    if (api === 'typesafe-systemone' && llm.baseUrl !== 'https://api.typesafe.ai/v1') fail('TypeSafe uses the fixed hosted endpoint');
    if (api === 'google-embeddings' && llm.baseUrl !== 'https://generativelanguage.googleapis.com/v1beta') fail('Google embeddings use the fixed hosted endpoint');
  }
  const authMode = body.authMode || 'api-key';
  if (!['api-key', 'none'].includes(authMode)) fail('authentication must be api-key or none');
  if (authMode === 'none' && (llm.provider !== 'openai-compatible' || !customEndpoints.includes(llm.baseUrl))) fail('no-auth requires an approved custom endpoint');
  if (authMode === 'none' && kind === 'language' && (llm.api !== 'openai-completions' || !openclaw.isLocalModelEndpoint(llm.baseUrl))) fail('this OpenClaw version requires a local OpenAI-compatible chat endpoint for no-auth');
  const fallbacks = kind === 'language' ? openclaw.uniqueModelIds(body.fallbacks).filter(m => m !== llm.model) : [];
  if (Array.isArray(body.fallbacks) && body.fallbacks.length > 8) fail('at most 8 fallback models');
  const extra = {};
  if (body.allowedModels !== undefined) {
    if (kind !== 'language' || body.allowedModels !== null && (!Array.isArray(body.allowedModels) || body.allowedModels.length > 64)) fail('allowedModels must be null or at most 64 language model IDs');
    const list = openclaw.uniqueModelIds(body.allowedModels);
    if (list.length && [llm.model, ...fallbacks].some(id => !list.includes(id))) fail('allowedModels must include the model and every fallback');
    extra.allowedModels = list.length ? list : null;
  }
  return { label, kind, ...llm, authMode, fallbacks, ...extra };
}
function profiles(policy) {
  const legacy = {
    id: 'legacy', label: '기존 기본 키', kind: 'language', authMode: 'api-key', provider: policy.llm_provider || null,
    api: policy.llm_api || null, baseUrl: policy.llm_base_url || null, model: policy.llm_model || null,
    fallbacks: policy.llm_fallbacks || [], catalog: policy.llm_catalog || [], allowedModels: policy.llm_allowed_models || null,
    fingerprint: policy.llm_key_fingerprint || null, updatedAt: policy.llm_updated_at || null, updatedBy: policy.llm_updated_by || null,
  };
  return [legacy, ...(Array.isArray(policy.llm_profiles) ? policy.llm_profiles : []).map(p => ({
    id: p.id, label: p.label, kind: p.kind, authMode: p.authMode || 'api-key', provider: p.provider, api: p.api, baseUrl: p.baseUrl, model: p.model,
    fallbacks: p.fallbacks || [], catalog: require('./agent-openclaw').sanitizeCatalog(p.catalog), ...(p.kind === 'language' ? { allowedModels: p.allowedModels || null } : {}), fingerprint: p.fingerprint || null, updatedAt: p.updatedAt || null, updatedBy: p.updatedBy || null,
    ...(p.endpointApproval ? { endpointApproval: { baseUrl: p.endpointApproval.baseUrl, approvedBy: p.endpointApproval.approvedBy, approvedAt: p.endpointApproval.approvedAt } } : {}),
  }))];
}
function routes(policy) { return { primary: 'legacy', coding: null, utility: null, embedding: null, judgment: null, ...(policy.llm_routes || {}) }; }
function resolveRole(policy, role) {
  const id = routes(policy)[role];
  const p = profiles(policy).find(p => p.id === id);
  return p && p.kind === ROLES[role] && (p.authMode === 'none' || p.fingerprint) && p.provider && p.model && p.baseUrl && p.api ? p : null;
}
function validateRoutes(body, policy) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !ROLES[k])) fail('unknown model purpose');
  const next = { ...routes(policy), ...body };
  for (const [role, id] of Object.entries(next)) {
    if (id === null && role !== 'primary') continue;
    assertProfileId(id);
    const p = profiles(policy).find(p => p.id === id);
    if (!p || p.kind !== ROLES[role]) fail(`key kind does not support ${role}`);
    if ((p.authMode !== 'none' && !p.fingerprint) || !p.model) fail(`configure the ${role} model before assigning it`);
  }
  return next;
}
module.exports = { ROLES, EXTRA_PRESETS, assertProfileId, envId, envProfileId, secretName, approvedCustomEndpoints, validateProfile, profiles, routes, resolveRole, validateRoutes };
