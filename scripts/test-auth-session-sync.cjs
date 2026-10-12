const ts=require(process.cwd()+'/node_modules/typescript');
const vm=require('node:vm');const fs=require('node:fs');const assert=require('node:assert/strict');
const output=ts.transpileModule(fs.readFileSync('src/app/core/auth.service.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true}}).outputText;
const helper=ts.transpileModule(fs.readFileSync('src/app/core/session-sync.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const hm={exports:{}};vm.runInNewContext(helper,{exports:hm.exports,atob});
const channels=[];let rejects=0;
class Channel{constructor(){channels.push(this)}postMessage(data){for(const c of channels)if(c!==this)queueMicrotask(()=>c.onmessage?.({data}))}}
const jwt=(sub,iat,aal)=>`h.${Buffer.from(JSON.stringify({sub,iat,aal,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.s`;
function tab(){let storage=new Map;const exports={};vm.runInNewContext(output,{exports,require:n=>n==='@angular/core'?{Injectable:()=>x=>x,signal:v=>Object.assign(()=>v,{set:x=>v=x})}:n==='./session-sync'?hm.exports:{normalizeTotpQrCode:x=>x},BroadcastChannel:Channel,window:{addEventListener(){},sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},clearTimeout(){},setTimeout(){return 1}},document:{addEventListener(){}},fetch:async()=>({ok:!rejects,json:async()=>({groups:['console.admin'],error:'rejected'})}),atob,Date,JSON,Number,String,Array,Map,Promise,AbortSignal,URLSearchParams});return new exports.AuthService}
const sleep=()=>new Promise(r=>setTimeout(r,20));
(async()=>{let a=tab(),b=tab(),other=tab();const i=Math.floor(Date.now()/1000);const s=(sub,iat,aal)=>({access_token:jwt(sub,iat,aal),refresh_token:'fixture'});
await a.activateSession(s('user',i,'aal1'));await b.activateSession(s('user',i,'aal1'));await other.activateSession(s('other',i,'aal1'));await sleep();
await a.activateSession(s('user',i,'aal2'));await sleep();assert.equal(b.assurance(),'aal2');assert.equal(other.assurance(),'aal1');
a.clearSession();await sleep();assert.equal(b.token(),'');assert.notEqual(other.token(),'');
a=tab();b=tab();await a.activateSession(s('blocked',i,'aal1'));await b.activateSession(s('blocked',i,'aal1'));await sleep();rejects=1;a.sessionChannel.postMessage({type:'session',subject:'blocked',session:s('blocked',i,'aal2')});await sleep();assert.equal(b.assurance(),'aal1');
console.log('Real AuthService multi-tab tests passed: MFA propagation, account isolation, logout propagation, server rejection.');})();
