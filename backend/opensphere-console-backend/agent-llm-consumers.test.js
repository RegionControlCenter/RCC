'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateProfile, validateRoutes, envId, envProfileId, secretName, resolveRole, approvedCustomEndpoints } = require('./agent-llm-profiles');
const { createProfileEmbeddingRouter, decisionInput, decisionOutput, evaluateDecision } = require('./agent-llm-consumers');
const { createDomainKnowledge } = require('./domain-knowledge');
const { buildOpenClawConfig, buildRuntimeManifests, DENIED_TOOLS, DEFAULT_LLM_ALLOWED_HOSTS } = require('./agent-openclaw');
const { createAgentRuntimeController } = require('./agent-runtime');
const id = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const fingerprint = 'sha256:0123456789abcdef';
const key = 'sk-fixture-NEVER-return-this-secret';
const gpuRoot = 'http://10.0.2.71:8000/v1';
const embedding = { id, label: '검색', kind: 'embedding', provider: 'openai', api: 'openai-embeddings', baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small', fingerprint };
const decision = { ...embedding, kind: 'decision', provider: 'typesafe', api: 'typesafe-systemone', baseUrl: 'https://api.typesafe.ai/v1', model: 'jev-latest' };
const withCredential = (p, fn) => fn(key);
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const throws = re => e => re.test(e?.msg || e?.message || '');

test('distinct same-provider keys produce stable, bounded SecretRefs and reject unsafe IDs', () => {
  assert.notEqual(envId(id), envId(secondId)); assert.notEqual(secretName(id), secretName(secondId));
  assert.equal(envProfileId(envId(id)), id); assert.equal(secretName('legacy'), 'polyon-agent-llm');
  for (const value of ['../other', 'RCC_MCP_TOKEN', 'bad', id + '/secrets']) assert.throws(() => secretName(value), throws(/invalid/));
});
test('profile transport is kind-specific and destinations are HTTPS allowlisted', () => {
  assert.equal(validateProfile(embedding, DEFAULT_LLM_ALLOWED_HOSTS).api, 'openai-embeddings');
  assert.equal(validateProfile(decision, DEFAULT_LLM_ALLOWED_HOSTS).model, 'jev-latest');
  for (const patch of [{ api: 'openai-completions' }, { baseUrl: 'http://api.openai.com/v1' }, { baseUrl: 'https://127.0.0.1/v1' }, { baseUrl: 'https://api.openai.com:8443/v1' }]) assert.throws(() => validateProfile({ ...embedding, ...patch }, DEFAULT_LLM_ALLOWED_HOSTS));
  assert.throws(() => validateProfile({ ...decision, baseUrl: 'https://api.openai.com/v1' }, DEFAULT_LLM_ALLOWED_HOSTS));
  assert.throws(() => validateProfile({ ...decision, model: 'gpt-fixture' }, DEFAULT_LLM_ALLOWED_HOSTS));
});
test('role assignment refuses wrong-kind, missing-key, dangling and arbitrary roles', () => {
  const policy = { llm_profiles: [embedding, decision], llm_routes: { primary: null } };
  for (const routes of [{ primary: id }, { coding: id }, { embedding: secondId }, { unknown: id }]) assert.throws(() => validateRoutes(routes, policy));
  assert.equal(resolveRole({ ...policy, llm_routes: { embedding: id } }, 'embedding').id, id);
  assert.equal(resolveRole({ ...policy, llm_routes: { embedding: secondId } }, 'embedding'), null);
});
test('chat and coding receive separate credentials, no decision/embedding keys or execution permissions', () => {
  const primary = { id: 'legacy', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'main', fingerprint };
  const coding = { ...primary, id, model: 'coder' };
  const cfg = buildOpenClawConfig({ subject: id, trustedProxyCidrs: ['10.42.0.0/16'], llm: primary, codingLlm: coding, utilityLlm: coding, mcpUrl: 'http://mcp/mcp' });
  assert.equal(cfg.models.providers.rcc.apiKey.id, 'RCC_LLM_API_KEY');
  assert.equal(cfg.agents.ownership, 'explicit');
  assert.equal(cfg.agents.entries.default.default, undefined, 'explicit ownership cannot use a legacy default marker');
  assert.equal(cfg.models.providers['rcc-coding'].apiKey.id, envId(id));
  assert.equal(cfg.agents.defaults.utilityModel, 'rcc-utility/coder');
  assert.deepEqual(cfg.agents.entries['rcc-coding'].tools, { allow: [], deny: ['*'] });
  assert.deepEqual(cfg.tools.deny, [...DENIED_TOOLS]);
  const manifest = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: id, hash: 'a'.repeat(20), config: cfg, mcpToken: 'fixture' });
  const env = manifest.deployment.spec.template.spec.containers[0].env;
  assert.equal(env.find(x => x.name === envId(id)).valueFrom.secretKeyRef.name, secretName(id));
  assert.equal(env.filter(x => x.name === envId(id)).length, 1);
  assert.ok(!JSON.stringify(cfg).includes(key));
});
test('credential consumption rechecks Secret ownership and fingerprint, never returns it as metadata', async () => {
  const actualFingerprint = require('./agent-openclaw').keyFingerprint(key);
  const selected = { ...embedding, fingerprint: actualFingerprint };
  let owned = true, fp = actualFingerprint;
  const runtime = createAgentRuntimeController({ namespace: 'polyon-rcc-agent', k8sRequest: async () => ({ ok: true, body: { metadata: { labels: { 'app.kubernetes.io/managed-by': owned ? 'polyon-rcc-backend' : 'other' }, annotations: { 'rcc.polyon.io/fingerprint': fp } }, data: { 'api-key': Buffer.from(key).toString('base64') } } }) });
  const meta = await runtime.llmSecretPresent(id); assert.equal(meta.present, true); assert.ok(!JSON.stringify(meta).includes(key));
  assert.equal(await runtime.withLlmCredential(selected, k => k === key), true);
  fp = 'changed'; await assert.rejects(runtime.withLlmCredential(selected, () => true), throws(/changed/));
  fp = actualFingerprint; owned = false; await assert.rejects(runtime.withLlmCredential(selected, () => true), throws(/unavailable/));
});
test('embedding uses only its selected credential/model and preserves ordering, normalization and query purpose', async () => {
  const calls = [];
  const router = createProfileEmbeddingRouter({ loadPolicy: async () => ({ llm_profiles: [embedding], llm_routes: { embedding: id } }), allowedHosts: DEFAULT_LLM_ALLOWED_HOSTS, withCredential, fetchImpl: async (url, init) => { calls.push({url,init}); return json({data:[{index:1,embedding:[0,2]},{index:0,embedding:[3,0]}]}); } });
  const selected = await router.current(); assert.equal(selected.model, embedding.model);
  assert.deepEqual(await selected.embed(['one','two'], 'query'), [[1,0],[0,1]]);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/embeddings');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${key}`); assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].init.body).input, ['one','two']);
});
test('Google embeddings use its key header and typed query/document tasks, never key-in-URL', async () => {
  let call;
  const p = { ...embedding, provider: 'google', api: 'google-embeddings', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-embedding-001' };
  const router = createProfileEmbeddingRouter({ loadPolicy: async () => ({ llm_profiles: [p], llm_routes: { embedding: id } }), allowedHosts: DEFAULT_LLM_ALLOWED_HOSTS, withCredential, fetchImpl: async (url, init) => { call={url,init};return json({embeddings:[{values:[1,0]}]});} });
  await (await router.current()).embed(['test'], 'passage');
  assert.equal(call.init.headers['x-goog-api-key'], key); assert.ok(!call.url.includes(key));
  assert.equal(JSON.parse(call.init.body).requests[0].taskType, 'RETRIEVAL_DOCUMENT');
});
test('unset embedding preserves local retrieval; assigned unavailable key never silently borrows local/default', async () => {
  const localClient = { model: 'local', embed: () => {} };
  let policy = {};
  const router = createProfileEmbeddingRouter({ loadPolicy: async () => policy, localClient, withCredential, allowedHosts: DEFAULT_LLM_ALLOWED_HOSTS });
  assert.equal(await router.current(), localClient);
  policy = { llm_routes: { embedding: id } }; await assert.rejects(router.current(), throws(/not configured/));
});
test('invalid embedding dimensions, zero vectors, credentials in response and quota failure fail without exposing diagnostics', async () => {
  for (const result of [{data:[{index:0,embedding:[0,0]}]}, {data:[{index:0,embedding:[1,0]},{index:0,embedding:[0,1]}]}, {data:[{index:0,embedding:[1]}]}, {secret:key,data:[{index:0,embedding:[1,0]}]}]) {
    const router = createProfileEmbeddingRouter({ loadPolicy: async () => ({llm_profiles:[embedding],llm_routes:{embedding:id}}), allowedHosts: DEFAULT_LLM_ALLOWED_HOSTS, withCredential, fetchImpl: async () => json(result) });
    await assert.rejects((await router.current()).embed(['one'],'query'));
  }
  const router = createProfileEmbeddingRouter({ loadPolicy: async () => ({llm_profiles:[embedding],llm_routes:{embedding:id}}), allowedHosts: DEFAULT_LLM_ALLOWED_HOSTS, withCredential, fetchImpl: async () => new Response(key,{status:429}) });
  await assert.rejects((await router.current()).embed(['one'],'query'), e => e.code===503 && !e.msg.includes(key));
});
test('changing embedding identity/dimension rebuilds the corpus and never mixes old vectors, even during pending query', async () => {
  let model = { model: 'a', revision: '1', embed: async texts => texts.map(() => [1,0]) };
  const domain = createDomainKnowledge({ seedPath: require('node:path').join(__dirname,'../manual-seeds/polyon-domain-knowledge.json'), embedding: { current: async () => model } });
  await domain.warm(); assert.equal((await domain.search('Pod 재시작')).retrieval.model,'a');
  let release;
  const old = model; old.embed = () => new Promise(resolve => { release=resolve; });
  const pending = domain.search('Pod 재시작');
  await new Promise(resolve=>setImmediate(resolve));
  model = { model: 'b', revision: '2', embed: async texts => texts.map(() => [0,1,0]) };
  await domain.warm(); release([[1,0]]);
  const stale = await pending; assert.equal(stale.retrieval.mode,'lexical');
  const fresh=await domain.search('Pod 재시작');assert.equal(fresh.retrieval.model,'b');assert.equal(fresh.retrieval.mode,'hybrid-rrf');
});
test('Jev sends explicit bounded rubrics, retains fractional probabilities, and cannot select credentials/model via input', async () => {
  const input={state:'only this evidence',questions:{ok:{type:'boolean',criteria:{true:'safe',false:'unsafe'}},route:{type:'choice',criteria:{a:'one',b:'two'}},rank:{type:'score',criteria:['low','high']}}};
  let call;
  const result=await evaluateDecision({profile:decision,input,withCredential,fetchImpl:async(url,init)=>{call={url,init};return json({model:'jev-1.13.0',answers:{ok:{type:'noul',noul:.37},route:{type:'choice',choice:'a',confidence:.6,probabilities:{a:.6,b:.4}},rank:{type:'score',score:.25,confidence:.8,probabilities:{'0':.75,'1':.25},legend:{'0':'low','1':'high'}}},usage:{input_tokens:4,output_tokens:3}});} });
  assert.equal(call.url,'https://api.typesafe.ai/v1/systemone');assert.equal(JSON.parse(call.init.body).model,'jev-latest');
  assert.equal(result.answers.ok.probabilityTrue,.37); assert.equal(result.answers.rank.score,.25);
  assert.ok(!JSON.stringify(result).includes(key));
  for (const patch of [{model:'other'},{apiKey:key},{profileId:secondId}]) assert.throws(()=>decisionInput({...input,...patch},decision.model));
});
test('Jev validates complete answer batches, types, labels, probabilities, rubric legends and token usage', () => {
  const input=decisionInput({state:null,questions:{a:{type:'choice',criteria:{yes:'yes',no:'no'}}}},'jev-latest');
  const answer={model:'jev-latest',answers:{a:{type:'choice',choice:'yes',confidence:.8,probabilities:{yes:.8,no:.2}}},usage:{input_tokens:1,output_tokens:2}};
  assert.equal(decisionOutput(answer,input).answers.a.choice,'yes');
  for (const bad of [{...answer,answers:{}},{...answer,answers:{a:{...answer.answers.a,choice:'unknown'}}},{...answer,answers:{a:{...answer.answers.a,probabilities:{yes:2,no:-1}}}},{...answer,usage:{input_tokens:-1,output_tokens:2}}]) assert.throws(()=>decisionOutput(bad,input));
  assert.throws(()=>decisionInput({state:'x'.repeat(33000),questions:{a:{type:'boolean'}}},'jev-latest'));
});
test('Jev rate limit, secret echo and cancellation do not become a false/negative judgment or a fallback call', async () => {
  const input={state:'evidence',questions:{a:{type:'boolean'}}};
  await assert.rejects(evaluateDecision({profile:decision,input,withCredential,fetchImpl:async()=>new Response(key,{status:429})}),e=>e.code===503&&!e.msg.includes(key));
  await assert.rejects(evaluateDecision({profile:decision,input,withCredential,fetchImpl:async()=>json({secret:key})}));
  const c=new AbortController();c.abort();
  await assert.rejects(evaluateDecision({profile:decision,input,withCredential,signal:c.signal,fetchImpl:async(_url,init)=>{init.signal.throwIfAborted();}}));
});

test('custom roots are exact and self-hosted models support every purpose without inventing credentials', () => {
  const {parseCustomEndpoints}=require('./agent-openclaw');
  assert.deepEqual(parseCustomEndpoints(JSON.stringify([gpuRoot,gpuRoot+'/'])),[gpuRoot]);
  for(const u of ['http://169.254.169.254/','http://127.0.0.1:8080/','http://user:secret@10.0.2.71:8000/v1','http://10.0.2.71/v1?token=x'])assert.throws(()=>parseCustomEndpoints([u]));
  const language={...embedding,provider:'openai-compatible',api:'openai-completions',kind:'language',baseUrl:gpuRoot,model:'custom/gemma',authMode:'none',fingerprint:null};
  const e={...language,id:secondId,kind:'embedding',api:'openai-embeddings'};
  const d={...language,id:'33333333-3333-4333-8333-333333333333',kind:'decision',api:'openai-decision'};
  const policy={llm_profiles:[language,e,d],llm_routes:{primary:id,coding:id,utility:id,embedding:secondId,judgment:d.id}};
  for(const p of [language,e,d])assert.equal(validateProfile(p,DEFAULT_LLM_ALLOWED_HOSTS,[gpuRoot]).authMode,'none');
  for(const role of ['primary','coding','utility','embedding','judgment'])assert.ok(resolveRole(policy,role));
  assert.deepEqual(validateRoutes(policy.llm_routes,policy),policy.llm_routes);
  for(const baseUrl of [gpuRoot.replace('8000','8001'),gpuRoot+'/other','http://10.0.2.72:8000/v1'])assert.throws(()=>validateProfile({...language,baseUrl},DEFAULT_LLM_ALLOWED_HOSTS,[gpuRoot]));
  assert.throws(()=>validateProfile({...language,baseUrl:'https://api.openai.com/v1'},DEFAULT_LLM_ALLOWED_HOSTS,[gpuRoot]));
  assert.throws(()=>validateProfile({...language,api:'openai-responses'},DEFAULT_LLM_ALLOWED_HOSTS,[gpuRoot]));
  const config=buildOpenClawConfig({subject:id,trustedProxyCidrs:['10.42.0.0/16'],llm:language,codingLlm:language,utilityLlm:language});
  for(const p of Object.values(config.models.providers)){assert.equal(p.authHeader,false);assert.equal(p.apiKey,undefined);}
  assert.equal(config.agents.defaults.utilityModel,'rcc-utility/custom/gemma');
});
test('no-auth credential consumption never looks up a Secret or borrows another key',async()=>{
  let reads=0;
  const runtime=createAgentRuntimeController({namespace:'polyon-rcc-agent',k8sRequest:async()=>{reads++;throw Error('must not read credentials');}});
  assert.equal(await runtime.withLlmCredential({id,authMode:'none'},async k=>{assert.equal(k,null);return 'anonymous';}),'anonymous');
  assert.equal(reads,0);
});
test('self-hosted embeddings send the selected model and no authorization header',async()=>{
  const p={...embedding,provider:'openai-compatible',baseUrl:gpuRoot,model:'custom-embedding',authMode:'none',fingerprint:null};
  let calls=0;
  const router=createProfileEmbeddingRouter({loadPolicy:async()=>({llm_profiles:[p],llm_routes:{embedding:id}}),allowedHosts:DEFAULT_LLM_ALLOWED_HOSTS,customEndpoints:[gpuRoot],withCredential:async(_p,fn)=>fn(null),fetchImpl:async(url,init)=>{
    calls++;assert.equal(url,gpuRoot+'/embeddings');assert.equal(init.headers.authorization,undefined);assert.equal(JSON.parse(init.body).model,'custom-embedding');return json({data:[{index:0,embedding:[3,4,0]}]});
  }});
  assert.deepEqual(await (await router.current()).embed(['query'],'query'),[[.6,.8,0]]);assert.equal(calls,1);
});
test('stored custom approval is exact and combines with existing operator roots',()=>{
  const grant={baseUrl:gpuRoot,approvedBy:id,approvedAt:'2026-10-12T00:00:00.000Z'};
  const p={...embedding,provider:'openai-compatible',baseUrl:gpuRoot,endpointApproval:grant};
  assert.deepEqual(approvedCustomEndpoints({llm_profiles:[p]},['https://operator.example.test/v1']),['https://operator.example.test/v1',gpuRoot]);
  assert.throws(()=>validateProfile({...p,provider:'openai'},DEFAULT_LLM_ALLOWED_HOSTS,[gpuRoot]));
  for(const patch of [{baseUrl:gpuRoot+'/changed'},{provider:'openai'},{id:'legacy'},{endpointApproval:{...grant,approvedBy:''}},{endpointApproval:{...grant,approvedAt:'invalid'}},{endpointApproval:{...grant,apiKey:'must-never-be-stored'}}])assert.deepEqual(approvedCustomEndpoints({llm_profiles:[{...p,...patch}]}),[]);
});
test('embedding routing uses the saved admin grant and refuses destination drift before sending a key',async()=>{
  const p={...embedding,provider:'openai-compatible',baseUrl:'https://gpu.example.test/v1',endpointApproval:{baseUrl:'https://gpu.example.test/v1',approvedBy:id,approvedAt:'2026-10-12T00:00:00.000Z'}};
  let calls=0;
  const router=createProfileEmbeddingRouter({loadPolicy:async()=>({llm_profiles:[p],llm_routes:{embedding:id}}),allowedHosts:DEFAULT_LLM_ALLOWED_HOSTS,withCredential,fetchImpl:async(url,init)=>{
    calls++;assert.equal(url,p.baseUrl+'/embeddings');assert.equal(init.headers.authorization,'Bearer '+key);return json({data:[{index:0,embedding:[3,4,0]}]});
  }});
  assert.deepEqual(await (await router.current()).embed(['query'],'query'),[[.6,.8,0]]);
  p.baseUrl='https://another.example.test/v1';await assert.rejects(router.current(),e=>e.code===400);assert.equal(calls,1);
});
test('generic decision models return typed rubric values and abstentions, never pretend to be calibrated Jev',async()=>{
  const p={...decision,provider:'openai-compatible',api:'openai-decision',baseUrl:gpuRoot,model:'custom-decision',authMode:'none',fingerprint:null};
  const input={state:{status:'ready'},questions:{ready:{type:'boolean'},choice:{type:'choice',criteria:{a:'first',b:'second'}},score:{type:'score',criteria:['poor','good']},unknown:{type:'boolean'}}};
  const answers={ready:{type:'boolean',value:true},choice:{type:'choice',value:'a',reason:'evidence'},score:{type:'score',value:.5},unknown:{type:'boolean',value:null,abstained:true,reason:'missing evidence'}};
  const r=await evaluateDecision({profile:p,input,withCredential:async(_p,fn)=>fn(null),fetchImpl:async(url,init)=>{
    assert.equal(url,gpuRoot+'/chat/completions');assert.equal(init.headers.authorization,undefined);const b=JSON.parse(init.body);assert.equal(b.model,'custom-decision');assert.equal(b.response_format.type,'json_object');assert.equal(JSON.parse(b.messages[1].content).questions.ready.type,'boolean');
    return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({answers})}}],usage:{prompt_tokens:9,completion_tokens:8}});
  }});
  assert.deepEqual(r.answers,answers);assert.equal(r.calibrated,false);assert.equal(r.evaluator,'custom-llm');assert.deepEqual(r.usage,{input_tokens:9,output_tokens:8});
});
test('generic judgment rejects malformed rubric answers, incomplete generation and outages without returning false',async()=>{
  const p={...decision,provider:'openai-compatible',api:'openai-decision',baseUrl:gpuRoot,model:'custom-decision'};
  const input={state:'evidence',questions:{ready:{type:'boolean'}}};
  for(const answer of [{ready:{type:'boolean',value:'false'}},{ready:{type:'boolean',value:false,confidence:1}},{ready:{type:'boolean',value:null,abstained:true}},{}]){
    await assert.rejects(evaluateDecision({profile:p,input,withCredential,fetchImpl:async()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({answers:answer})}}]})}),e=>e.code===502);
  }
  for(const finish_reason of ['length','tool_calls'])await assert.rejects(evaluateDecision({profile:p,input,withCredential,fetchImpl:async()=>json({choices:[{finish_reason,message:{content:'{}'}}]})}));
  await assert.rejects(evaluateDecision({profile:p,input,withCredential,fetchImpl:async()=>new Response(key,{status:503})}),e=>e.code===503&&!e.msg.includes(key));
});
