'use strict';
// PolyON adaptation of Console's common OS Shell command boundary.
const {createHash}=require('node:crypto');
const {validateSchema,validateValue}=require('./vendor/bounded-schema.cjs');
const {TOOL_DEFINITIONS}=require('../rcc-ops-mcp/tools');
const {CONTROL_TOOL_IDS}=require('./control-tools');
const IDS=Object.freeze({fleet_status:'polyon.fleet.status',host_status:'polyon.host.status',agent_status:'polyon.agent.status',ingress_delete_plan:'polyon.ingress.delete.plan',pod_metrics:'polyon.pods.metrics',deployment_restart_plan:'polyon.deployment.restart.plan',deployment_verify:'polyon.deployment.verify',deployment_restart_request:'polyon.deployment.restart.request',request_status:'polyon.requests.status',host_metrics:'polyon.host.metrics',manual_search:'polyon.manual.search',manual_read:'polyon.manual.read',host_journal_request:'polyon.host.journal.request',certificate_plan:'polyon.certificate.plan',node_config_status:'polyon.node.config.status',node_config_request:'polyon.node.config.request',k3s_config_plan:'polyon.k3s.config.plan',ingress_verify:'polyon.ingress.verify',ingress_plan:'polyon.ingress.plan',domain_status:'polyon.domain.status',cluster_summary:'polyon.cluster.summary',list_pods:'polyon.pods.list',describe_resource:'polyon.resources.describe',list_events:'polyon.events.list',pod_logs:'polyon.pods.logs',propose_change:'polyon.changes.propose'});
const fail=(code,msg)=>{throw {code,msg,sideEffect:'none'};};
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const digest=x=>'sha256:'+createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function bound(s){const r={...s};if(s.type==='object')r.required=s.required||[];if(s.type==='string')r.maxLength=s.maxLength||253;if(s.items)r.items=bound(s.items);if(s.properties)r.properties=Object.fromEntries(Object.entries(s.properties).map(([k,v])=>[k,bound(v)]));return r;}
// Specialist model calls have their own bounded, signed endpoint; they are
// not OS Shell commands and do not change the existing operation contract.
const DEFINITIONS=Object.freeze(TOOL_DEFINITIONS.filter(t=>!CONTROL_TOOL_IDS.includes(t.name)).map(t=>{if(!IDS[t.name])throw new Error('Unmapped OS Shell command '+t.name);return Object.freeze({id:IDS[t.name],tool:t.name,owner:'polyon',kind:['propose_change','node_config_request','host_journal_request','deployment_restart_request'].includes(t.name)?'proposal':'read',requiredPermission:'console.agent.use',description:t.description,argumentSchema:bound({...t.inputSchema,properties:Object.fromEntries(Object.entries(t.inputSchema.properties).filter(([k])=>k!=='requestId')),required:(t.inputSchema.required||[]).filter(k=>k!=='requestId')})});}));
for(const d of DEFINITIONS.filter(d=>d.tool!=='propose_change'))validateSchema(d.argumentSchema);
const REVISION=digest(DEFINITIONS);
function validate(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['command','arguments','requestId','contractRevision'].includes(k)))fail(400,'invalid command request');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId||''))fail(400,'requestId must be a UUID');
 const def=DEFINITIONS.find(d=>d.id===body.command);if(!def)fail(404,'unknown OS Shell command');
 if(body.contractRevision!==undefined&&body.contractRevision!==REVISION)fail(409,'command contract changed; rediscover commands');
 const args=body.arguments||{};
 if(!args||typeof args!=='object'||Array.isArray(args)||Buffer.byteLength(JSON.stringify(args))>256*1024)fail(400,'invalid command arguments');
 if(Object.keys(args).some(k=>!Object.hasOwn(def.argumentSchema.properties,k)))fail(400,'unexpected command argument');
 if(def.tool!=='propose_change'){try{validateValue(def.argumentSchema,args);}catch(e){fail(400,e.message);}}
 return {def,args};
}
function createCommandControl({authorize,read,propose,validateProposal,ledger,record,now=Date.now}){
 async function catalog(context){await authorize(context);return {schema:'polyon.os-shell.catalog/v1',contractRevision:REVISION,observedAt:new Date(now()).toISOString(),commands:DEFINITIONS.map(d=>({...d,allowed:!context.system||d.kind==='read'}))};}
 async function execute(context,body){
  await authorize(context);const {def,args}=validate(body);
  if(def.kind==='proposal'){if(context.system)fail(403,'system agent cannot propose changes');await validateProposal(args,def,context);}
  const requestId=body.requestId.toLowerCase();const hash=digest({command:def.id,arguments:args,contractRevision:REVISION});
  const envelope=(state,data)=>({schema:'polyon.os-shell.result/v1',owner:'polyon',command:def.id,requestId,contractRevision:REVISION,observedAt:new Date(now()).toISOString(),kind:def.kind,state,applied:false,verified:false,data});
  if(def.kind==='read'){
   let result;try{result=await read(def.tool,args,context);}catch(error){await authorize(context);await record(context,{def,args,ok:false,result:{summary:String(error.msg||error.message||'read failed')}});throw error;}await authorize(context);
   await record(context,{def,args,ok:true,result});
   return envelope('Observed',{source:result.source,text:result.wrapped,resultDigest:result.digest,summary:result.summary});
  }
  const claim=await ledger.claim(context,requestId,def.id,hash);
  await authorize(context);
  if(claim.state==='conflict')fail(409,'requestId belongs to different command inputs');
  if(claim.state==='recorded')return {...claim.result,replayed:true};
  if(claim.state!=='claimed')throw {code:409,msg:'prior outcome is unknown; inspect the original request before any recovery',sideEffect:'unknown',requestId};
  // Claim precedes dispatch. No automatic replay after an uncertain dispatch.
  try{
   await authorize(context);
   const result=await propose(context,args,requestId,def);
   const output=envelope('Proposed',{proposal:result,reminder:'Proposal only. Nothing has been applied. Explicit authorised operator approval is required.'});
   await ledger.finish(context,requestId,hash,output);
   return output;
  }catch(e){await ledger.unknown(context,requestId).catch(()=>undefined);throw {code:503,msg:'proposal outcome is uncertain; inspect the original request, do not submit a new ID blindly',sideEffect:'unknown',requestId};}
 }
 async function inspect(context,requestId){await authorize(context);if(!/^[0-9a-f-]{36}$/i.test(requestId||''))fail(400,'invalid requestId');return ledger.inspect(context,requestId.toLowerCase());}
 return {catalog,execute,inspect};
}
module.exports={IDS,DEFINITIONS,REVISION,validate,createCommandControl};
