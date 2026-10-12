'use strict';
const {normalizeParameters}=require('../opensphere-console-backend/operation-api');
const {wrapUntrusted}=require('../rcc-ops-mcp/tools');
const {createHash}=require('node:crypto');
const fail=(code,msg)=>{throw {code,msg};};
const label=/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
function createNodeControl({verifyOperator,requireAssurance,restRequest,requestOperation,now=Date.now}){
 function target(args){if(!label.test(args.controlCenterId||'')||!label.test(args.hostId||''))fail(400,'invalid enrolled host target');}
 async function host(context,args,permission='console.hosts.read'){
  target(args);if(context.system)fail(403,'system agent has no host operator authority');
  const actor=await verifyOperator(context.req,args.controlCenterId,permission);
  if(actor.sub!==context.actor.sub)fail(403,'host operator identity changed');
  const rows=await restRequest('host',{query:`select=id,host_id,status,host_snapshot(payload,collected_at)&control_center_id=eq.${args.controlCenterId}&host_id=eq.${args.hostId}`});
  const value=rows?.[0];if(!value||value.status!=='active')fail(404,'active enrolled host unavailable');
  const snap=Array.isArray(value.host_snapshot)?value.host_snapshot[0]:value.host_snapshot;
  return {actor,value,snapshot:snap?.payload,at:Date.parse(snap?.collected_at||'')};
 }
 async function status(context,args){const h=await host(context,args);const result={controlCenterId:args.controlCenterId,hostId:args.hostId,active:true,collectedAt:Number.isFinite(h.at)?new Date(h.at).toISOString():null,fresh:Number.isFinite(h.at)&&now()-h.at>=-5000&&now()-h.at<=120000,k3sEnabled:h.snapshot?.operations?.k3sEnabled===true,k3sConfigDigest:h.snapshot?.operations?.k3sConfigDigest||null};const text=JSON.stringify(result);const wrapped=wrapUntrusted('polyon:node-config-status',text);return {source:'polyon:node-config-status',text,wrapped,digest:'sha256:'+createHash('sha256').update(wrapped).digest('hex'),summary:text};}
 async function admit(context,args){const h=await host(context,args,'console.hosts.operate');requireAssurance(h.actor);
  if(!Number.isFinite(h.at)||now()-h.at>120000||h.at-now()>5000)fail(409,'fresh node snapshot is required');
  if(h.snapshot?.operations?.k3sEnabled!==true)fail(409,'node k3s configuration authority is not enabled');
  if(typeof args.reason!=='string'||args.reason.trim().length<8||args.reason.length>500)fail(400,'review reason must be 8-500 characters');
  return normalizeParameters('k3s.configure',{content:args.content,expectedDigest:args.expectedDigest},{snapshot:h.snapshot});
 }
 async function request(context,args){await admit(context,args);let statusCode=200,result;
  const response={writeHead(status){statusCode=status;},end(bytes){result=JSON.parse(String(bytes));}};
  await requestOperation(context.req,response,args.controlCenterId,args.hostId,{operation:'k3s.configure',reason:args.reason,parameters:{content:args.content,expectedDigest:args.expectedDigest}});
  if(statusCode>=400)fail(statusCode,result?.error||'node operation refused');
  return result;
 }
 async function admitJournal(context,args){await host(context,args,'console.hosts.operate');if(typeof args.reason!=='string'||args.reason.trim().length<8||args.reason.length>500)fail(400,'reason required');return normalizeParameters('journal.query',{units:args.units,since:args.since,lines:args.lines});}
 async function requestJournal(context,args){const parameters=await admitJournal(context,args);let code=200,result;const res={writeHead(c){code=c;},end(b){result=JSON.parse(String(b));}};await requestOperation(context.req,res,args.controlCenterId,args.hostId,{operation:'journal.query',reason:args.reason,parameters});if(code>=400)fail(code,result?.error||'journal request refused');return result;}
 return {status,admit,request,admitJournal,requestJournal};
}
module.exports={createNodeControl};
