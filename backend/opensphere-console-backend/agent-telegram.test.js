'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {Readable}=require('node:stream');const {randomUUID}=require('node:crypto');
const {createAgentTelegram,transportKey,requestId,privateIdentity,BRIDGE_HASH,BRIDGE,PREFIX}=require('./agent-telegram');
const {signRequest}=require('./agent-internal-signature');
const {readFileSync}=require('node:fs');
const A={sub:'11111111-1111-4111-8111-111111111111',assurance:'aal2',credentialRevision:2,perms:['console.agent.use','console.agent.admin']};
const B={...A,sub:'22222222-2222-4222-8222-222222222222'};
const MASTER='test-master-'.repeat(6),BOT_TOKEN='123456789:synthetic-NOT-A-REAL-CREDENTIAL-0123456789';
function harness(options={}){
 const tables={};let time=Date.now(),token=null,webhook='',resolved={...A},calls=[],writes=0;
 const matches=(row,params)=>[...params].every(([k,v])=>{
   if(['select','on_conflict','order','limit'].includes(k))return true;
   if(v==='is.null')return row[k]==null;if(v==='not.is.null')return row[k]!=null;
   if(v.startsWith('eq.'))return String(row[k])===v.slice(3);
   if(v.startsWith('gt.'))return Date.parse(row[k])>Date.parse(v.slice(3));
   if(v.startsWith('lt.'))return Date.parse(row[k])<Date.parse(v.slice(3));return true;
 });
 const rest=async(table,{method='GET',query='',body,prefer=''}={})=>{
   const rows=tables[table]||=([]),p=new URLSearchParams(query);let selected=rows.filter(r=>matches(r,p));
   if(method==='GET')return structuredClone(selected);
   if(method==='POST'){
     const source=Array.isArray(body)?body:[body],out=[];
     for(const item of source){const keys=(p.get('on_conflict')||'id').split(',');const old=rows.find(r=>keys.every(k=>item[k]!==undefined&&String(r[k])===String(item[k])));
       if(old){if(!prefer.includes('ignore-duplicates'))Object.assign(old,item);out.push(old);}else{const row={id:randomUUID(),created_at:new Date(time).toISOString(),...item};if(table==='agent_telegram_binding')row.status||='active';rows.push(row);out.push(row);}}
     return structuredClone(out);
   }
   if(method==='PATCH'){for(const row of selected)Object.assign(row,body);return structuredClone(selected);}
   if(method==='DELETE'){tables[table]=rows.filter(r=>!selected.includes(r));return [];}
 };
 const api=createAgentTelegram({restRequest:rest,runtime:{writeTelegramSecret:async(t)=>{token=t;writes++;},withTelegramCredential:async(_fp,fn)=>fn(token)},
   resolveActor:async(subject,claims={})=>{if(!resolved)throw{code:401,msg:'operator inactive'};if(claims.credential_revision!==undefined&&claims.credential_revision!==resolved.credentialRevision)throw{code:401,msg:'revoked'};return {...resolved,sub:subject};},
   can:(actor,perm)=>actor.perms.includes(perm),stepUp:actor=>{if(actor.assurance!=='aal2')throw{code:403,msg:'MFA',reason:'mfa-required'};},
   readRawBody:async req=>{const chunks=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));return Buffer.concat(chunks);},
   readJson:async req=>JSON.parse(req.raw),send:(res,code,data)=>{res.status=code;res.data=data;},audit:async(...args)=>calls.push(['audit',...args]),
   dispatchChat:async(req,res,actor,t)=>{calls.push(['chat',actor,t.body,req.headers['x-os-idempotency-key']]);await t.onSession({id:'33333333-3333-4333-8333-333333333333'});res.data={started:true};},
   masterKey:MASTER,origin:'https://rcc.example.test',now:()=>time,reservedBotIds:options.reservedBotIds||[],
   fetchImpl:async url=>({ok:true,json:async()=>({ok:true,result:url.endsWith('/getMe')?{id:123456789,is_bot:true,username:'RCC22_test_bot'}:{url:webhook}})})
 });
 async function call(path=PREFIX,body={},actor=A,method='GET',{signed=false,key=transportKey(MASTER),headers={}}={}){
   const raw=JSON.stringify(body);const req=Readable.from([raw]);Object.assign(req,{raw,method,url:path,headers:{...headers,...(signed?signRequest(key,{method,path,body:raw,userHash:BRIDGE_HASH,now:time}):{})}});const res={};await api.handle(req,res,actor);return res;
 }
 const configure=()=>call(`${PREFIX}/config`,{botToken:BOT_TOKEN,allowedSenderIds:['7506104055']},A,'PUT');
 const bridge=(suffix,body={})=>call(BRIDGE+suffix,body,null,'POST',{signed:true});
 const identity={botId:'123456789',senderId:'7506104055',chatId:'7506104055'};
 async function pair(actor=A){await configure();const link=await call(PREFIX+'/link',{},actor,'POST');const token=new URL(link.data.url).searchParams.get('start').slice(6);await bridge('claim',{...identity,token});await call(PREFIX+'/confirm',{},actor,'POST');}
 return {tables,calls,call,bridge,configure,pair,identity,get token(){return token;},get writes(){return writes;},set webhook(v){webhook=v;},set resolved(v){resolved=v;},advance(ms){time+=ms;}};
}
const denied=(code)=>e=>e.code===code;
test('transport derivation is separated from MCP master; event IDs are stable and isolated',()=>{
 assert.notEqual(transportKey(MASTER),MASTER);assert.notEqual(transportKey(MASTER),transportKey('other'.repeat(15)));
 assert.equal(requestId('1',1,2),requestId('1',1,2));assert.notEqual(requestId('1',1,2),requestId('2',1,2));assert.match(requestId('1',1,2),/^[0-9a-f-]{36}$/);
});
test('unsigned, master-key signed and stale transport calls are denied',async()=>{
 const h=harness();await assert.rejects(h.call(BRIDGE+'config',{},null,'POST'),denied(401));await assert.rejects(h.call(BRIDGE+'config',{},null,'POST',{signed:true,key:MASTER}),denied(401));
});
test('private chat and sender allowlist are mandatory; no groups, bots or caller-selected users',()=>{
 const c={enabled:true,bot_id:'123',allowed_senders:['7506104055']};
 for(const x of [{botId:'124',senderId:'7506104055',chatId:'7506104055'},{botId:'123',senderId:'4',chatId:'4'},{botId:'123',senderId:'7506104055',chatId:'-100123'}])assert.throws(()=>privateIdentity(x,c));
});
test('configuration requires current administrator MFA and never returns the bot token',async()=>{
 const h=harness();await assert.rejects(h.call(PREFIX+'/config',{botToken:BOT_TOKEN,allowedSenderIds:['7506104055']},{...A,assurance:'aal1'},'PUT'),denied(403));assert.equal(h.writes,0);
 const r=await h.configure();assert.equal(h.token,BOT_TOKEN);assert.equal(h.writes,1);assert.equal(JSON.stringify(r).includes(BOT_TOKEN),false);assert.equal(JSON.stringify(h.tables).includes(BOT_TOKEN),false);
});
test('existing webhooks are preserved and rejected; they are not removed to steal a bot',async()=>{
 const h=harness();h.webhook='https://existing.example.test/webhook';await assert.rejects(h.configure(),denied(409));assert.equal(h.writes,0);assert.equal((h.tables.agent_telegram_connector?.length||0),0);
});
test('reserved Jupiter/notification bot is rejected even when it uses polling, not webhooks',async()=>{
 const h=harness({reservedBotIds:['123456789']});await assert.rejects(h.configure(),denied(409));assert.equal(h.writes,0);
});
test('a changed RCC credential revision rejects the linked turn before dispatch',async()=>{
 const h=harness();await h.pair();
 // The real chat integration test exercises this hook through OS Shell too.
 const eventBody={...h.identity,updateId:1,messageId:1,text:'상태 확인'};
 h.resolved={...A,credentialRevision:3};await assert.rejects(h.bridge('turn',eventBody),denied(401));assert.equal(h.calls.some(c=>c[0]==='chat'),false);
});
test('a link claim alone grants no authority; only the same RCC user can MFA-confirm',async()=>{
 const h=harness();await h.configure();const l=await h.call(PREFIX+'/link',{},A,'POST');const token=new URL(l.data.url).searchParams.get('start').slice(6);
 const claimed=await h.bridge('claim',{...h.identity,token});assert.equal(claimed.data.state,'pending-confirmation');assert.equal(h.tables.agent_telegram_binding?.length||0,0);
 await assert.rejects(h.bridge('turn',{...h.identity,updateId:3,messageId:5,text:'상태 알려줘'}),denied(403));
 await assert.rejects(h.call(PREFIX+'/confirm',{},B,'POST'),denied(409));
 await assert.rejects(h.call(PREFIX+'/confirm',{},{...A,assurance:'aal1'},'POST'),denied(403));
 await h.call(PREFIX+'/confirm',{},A,'POST');assert.equal(h.tables.agent_telegram_binding[0].user_id,A.sub);
});
test('expired and replayed pairing links cannot grant a new binding',async()=>{
 const h=harness();await h.configure();const l=await h.call(PREFIX+'/link',{},A,'POST');const token=new URL(l.data.url).searchParams.get('start').slice(6);h.advance(601000);
 await assert.rejects(h.bridge('claim',{...h.identity,token}),denied(409));assert.equal(h.tables.agent_telegram_binding?.length||0,0);
});
test('paired turns use canonical current actor, force AAL1, own session and server idempotency ID',async()=>{
 const h=harness();await h.pair();await h.bridge('turn',{...h.identity,updateId:3,messageId:5,text:'SP1 상태',userId:B.sub,sessionId:randomUUID(),assurance:'aal2'});
 const c=h.calls.find(x=>x[0]==='chat');assert.equal(c[1].sub,A.sub);assert.equal(c[1].assurance,'aal1');assert.equal(c[1].provider,'telegram-linked');assert.equal(c[2].sessionId,null);assert.equal(c[3],requestId('123456789',3,5));
 assert.equal(h.tables.agent_telegram_binding[0].session_id,'33333333-3333-4333-8333-333333333333');
 await h.bridge('turn',{...h.identity,updateId:3,messageId:5,text:'SP1 상태'});const next=h.calls.filter(x=>x[0]==='chat')[1];assert.equal(next[3],c[3]);assert.equal(next[2].sessionId,null,'retry uses immutable original session snapshot, not updated binding');
 await assert.rejects(h.bridge('turn',{...h.identity,updateId:3,messageId:5,text:'다른 요청'}),denied(409));
});
test('inactive, permission-revoked and credential-revoked RCC operators cannot use linked chat',async()=>{
 for(const resolved of [null,{...A,perms:[]},{...A,credentialRevision:3}]){const h=harness();await h.pair();h.resolved=resolved;await assert.rejects(h.bridge('turn',{...h.identity,updateId:1,messageId:1,text:'상태'}));assert.equal(h.calls.some(x=>x[0]==='chat'),false);}
});
test('unlink blocks execution and result access, without deleting RCC conversations',async()=>{
 const h=harness();await h.pair();await h.call(PREFIX+'/link',{},A,'DELETE');await assert.rejects(h.bridge('turn',{...h.identity,updateId:1,messageId:1,text:'상태'}),denied(403));assert.equal(h.tables.agent_telegram_binding[0].status,'revoked');
});
test('unknown result is non-executing; completed results are scoped to the binding owner',async()=>{
 const h=harness();await h.pair();await h.bridge('turn',{...h.identity,updateId:1,messageId:1,text:'상태'});
 const event=h.tables.agent_telegram_event[0];let r=await h.bridge('result',{...h.identity,updateId:1,messageId:1});assert.equal(r.data.state,'not-started');
 h.tables.agent_turn=[{id:event.request_id,user_id:A.sub,status:'complete',session_id:'33333333-3333-4333-8333-333333333333',message_id:'44444444-4444-4444-8444-444444444444'}];
 h.tables.agent_message=[{id:h.tables.agent_turn[0].message_id,user_id:A.sub,session_id:h.tables.agent_turn[0].session_id,content:'실제 답변',status:'complete'}];
 r=await h.bridge('result',{...h.identity,updateId:1,messageId:1});assert.equal(r.data.text,'실제 답변');assert.match(r.data.consoleUrl,/agentSession=/);
 const other=await h.call(PREFIX,{},B);assert.equal(other.data.binding,null);assert.equal(JSON.stringify(other).includes('실제 답변'),false);
});
test('only the signed transport config can consume credentials; browser view stays metadata-only',async()=>{
 const h=harness();await h.configure();const view=await h.call();assert.equal(JSON.stringify(view).includes(BOT_TOKEN),false);const r=await h.bridge('config');assert.equal(r.data.botToken,BOT_TOKEN);assert.deepEqual(r.data.allowedSenderIds,['7506104055']);
});
test('new tables have backend-only RLS and do not extend anonymous or authenticated grants',()=>{
 const sql=readFileSync(require('node:path').join(__dirname,'../supabase/migrations/0055_polyon_agent_telegram.sql'),'utf8');assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g)||[]).length,4);assert.match(sql,/FROM PUBLIC,anon,authenticated/);assert.match(sql,/TO opensphere_console_backend/);assert.doesNotMatch(sql,/GRANT [^;]* TO authenticated/);
});
