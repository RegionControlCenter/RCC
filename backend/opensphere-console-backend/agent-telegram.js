'use strict';
// Telegram carries a user's messages, NOT their browser session or AAL2. The
// bridge has a domain-separated transport key; it cannot choose a RCC subject.
const { randomBytes, createHash, createHmac } = require('node:crypto');
const { createVerifier } = require('./agent-internal-signature');
const PREFIX = '/api/agent/telegram';
const BRIDGE = `${PREFIX}/bridge/`;
const BRIDGE_HASH = createHash('sha256').update('rcc22-telegram-transport').digest('hex').slice(0,20);
const ID = /^[1-9][0-9]{0,19}$/;
const TOKEN = /^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = value => createHash('sha256').update(String(value)).digest('hex');
function transportKey(master) {
  if (!master || master.length < 32) throw Error('agent key unavailable');
  return createHmac('sha256',master).update('RCC22-TELEGRAM-TRANSPORT-V1').digest('hex');
}
function requestId(bot,update,message) {
  const hex=digest(`RCC22-TG-V1:${bot}:${update}:${message}`).slice(0,32).split(''); hex[12]='5'; hex[16]=((parseInt(hex[16],16)&3)|8).toString(16);
  return `${hex.slice(0,8).join('')}-${hex.slice(8,12).join('')}-${hex.slice(12,16).join('')}-${hex.slice(16,20).join('')}-${hex.slice(20).join('')}`;
}
const error = (code,msg,extra={})=>({code,msg,...extra});
function privateIdentity(body, config) {
  const bot=String(body.botId||''), sender=String(body.senderId||''), chat=String(body.chatId||'');
  if (!config?.enabled || bot!==config.bot_id) throw error(409,'22 Telegram 연결이 설정되지 않았거나 변경됐습니다.');
  if (!ID.test(sender) || sender!==chat || !config.allowed_senders?.includes(sender)) throw error(403,'허용된 Telegram 개인 대화가 아닙니다.');
  return {bot,sender,chat};
}
function createAgentTelegram({restRequest,runtime,resolveActor,can,stepUp,readRawBody,readJson,send,audit,dispatchChat,bindTransportRequest=()=>()=>{},masterKey,origin,reservedBotIds=[],fetchImpl=fetch,now=()=>Date.now()}) {
  const verify=masterKey?.length>=32 ? createVerifier(transportKey(masterKey),{now}) : null;
  const first=async(table,query)=>(await restRequest(table,{query}))?.[0]||null;
  const config=()=>first('agent_telegram_connector','select=*&id=eq.1');
  const need=(actor,perm)=>{if(!can(actor,perm))throw error(403,`requires ${perm}`);};
  const ownerQuery=actor=>`user_id=eq.${encodeURIComponent(actor.sub)}`;
  let lastPurge=0;
  async function purge() {
    if(now()-lastPurge<3600000)return; lastPurge=now();
    await restRequest('agent_telegram_link',{method:'DELETE',query:`expires_at=lt.${encodeURIComponent(new Date(now()-86400000).toISOString())}`,prefer:'return=minimal'});
    await restRequest('agent_telegram_event',{method:'DELETE',query:`created_at=lt.${encodeURIComponent(new Date(now()-7*86400000).toISOString())}`,prefer:'return=minimal'});
  }
  function publicConfig(c) { return {configured:!!c?.enabled,botUsername:c?.username||null,botId:c?.bot_id||null,lastSeenAt:c?.last_seen_at||null}; }
  async function currentActor(binding) {
    if(!binding || binding.status!=='active')throw error(403,'먼저 RCC 화면에서 이 Telegram 계정을 연결해 주세요.');
    const actor=await resolveActor(binding.user_id,{credential_revision:binding.credential_revision});
    if(!actor || actor.sub!==binding.user_id || Number(actor.credentialRevision)!==Number(binding.credential_revision))throw error(401,'RCC 사용자 연결이 만료됐습니다.');
    need(actor,'console.agent.use');
    // No Telegram message, signature or local config can assert a browser MFA.
    return {...actor,assurance:'aal1',provider:'telegram-linked',authSessionId:null,deviceId:null,cliCredentialType:null,cliScope:null};
  }
  async function bound(body,c) {
    const who=privateIdentity(body,c);
    const binding=await first('agent_telegram_binding',`select=*&bot_id=eq.${who.bot}&sender_id=eq.${who.sender}&chat_id=eq.${who.chat}&status=eq.active`);
    return {who,binding,actor:await currentActor(binding)};
  }
  async function telegram(token,method) {
    try {
      const response=await fetchImpl(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(10000)});
      const data=await response.json(); if(!response.ok||data.ok!==true)throw Error('rejected'); return data.result;
    } catch {throw error(502,'Telegram 봇 정보를 확인하지 못했습니다. 전용 봇 토큰과 연결을 확인해 주세요.');}
  }
  async function configure(actor,body) {
    need(actor,'console.agent.admin'); stepUp(actor);
    const token=String(body.botToken||'').trim();
    const senders=[...new Set((Array.isArray(body.allowedSenderIds)?body.allowedSenderIds:[]).map(String))];
    if(!TOKEN.test(token)||senders.length<1||senders.length>10||senders.some(v=>!ID.test(v)))throw error(400,'전용 봇 토큰과 허용할 Telegram 사용자 식별자를 확인해 주세요.');
    const bot=await telegram(token,'getMe');
    if(!bot?.is_bot||String(bot.id)!==token.split(':')[0]||!/^[A-Za-z0-9_]{5,32}$/.test(bot.username||''))throw error(400,'유효한 Telegram 봇이 아닙니다.');
    if(reservedBotIds.includes(String(bot.id)))throw error(409,'주피터 또는 기존 연결의 봇입니다. 22 전용 새 봇을 사용해 주세요.');
    const webhook=await telegram(token,'getWebhookInfo');
    if(webhook?.url)throw error(409,'이 봇은 다른 웹훅에서 사용 중입니다. 주피터·알림 봇이 아닌 22 전용 봇을 사용해 주세요.');
    const before=await config();
    const fp=`sha256:${digest(token).slice(0,16)}`;
    await runtime.writeTelegramSecret(token,{fingerprint:fp});
    await restRequest('agent_telegram_connector',{method:'POST',query:'on_conflict=id',prefer:'resolution=merge-duplicates,return=representation',body:{id:1,bot_id:String(bot.id),username:bot.username,fingerprint:fp,allowed_senders:senders,enabled:true,last_seen_at:null,updated_by:actor.sub,updated_at:new Date(now()).toISOString()}});
    if(before && (before.bot_id!==String(bot.id)||before.fingerprint!==fp||JSON.stringify(before.allowed_senders)!==JSON.stringify(senders))) {
      // Credential/bot/allowlist changes revoke old bindings; re-link explicitly.
      await restRequest('agent_telegram_binding',{method:'PATCH',query:'status=eq.active',body:{status:'revoked',revoked_at:new Date(now()).toISOString()},prefer:'return=minimal'});
      await restRequest('agent_telegram_link',{method:'DELETE',query:'user_id=not.is.null',prefer:'return=minimal'});
    }
    await audit(actor,'agent.telegram.configure','telegram','ok',{botId:String(bot.id),fingerprint:fp,allowedSenders:senders});
    return publicConfig(await config());
  }
  async function view(actor) {
    need(actor,'console.agent.use');
    const [c,b,l]=await Promise.all([config(),first('agent_telegram_binding',`select=id,bot_id,sender_id,session_id,status,created_at&${ownerQuery(actor)}&status=eq.active`),first('agent_telegram_link',`select=expires_at,pending_sender_id,pending_chat_id&${ownerQuery(actor)}`)]);
    return {...publicConfig(c),binding:b?{id:b.id,senderId:b.sender_id,sessionId:b.session_id,createdAt:b.created_at}:null,pending:l&&Date.parse(l.expires_at)>now()?{expiresAt:l.expires_at,senderId:l.pending_sender_id,chatId:l.pending_chat_id}:null,canAdmin:can(actor,'console.agent.admin')};
  }
  async function link(actor) {
    need(actor,'console.agent.use'); stepUp(actor); const c=await config();
    if(!c?.enabled)throw error(409,'먼저 관리자가 22 전용 Telegram 봇을 설정해야 합니다.');
    const current=await resolveActor(actor.sub); need(current,'console.agent.use');
    const existing=await first('agent_telegram_binding',`select=id&${ownerQuery(actor)}&status=eq.active`);
    if(existing)throw error(409,'이미 연결된 계정이 있습니다. 연결 해제 후 새로 연결해 주세요.');
    const token=randomBytes(32).toString('base64url'),expiresAt=new Date(now()+10*60000).toISOString();
    await restRequest('agent_telegram_link',{method:'POST',query:'on_conflict=user_id',prefer:'resolution=merge-duplicates,return=minimal',body:{user_id:actor.sub,bot_id:c.bot_id,token_hash:digest(token),credential_revision:current.credentialRevision,expires_at:expiresAt,pending_sender_id:null,pending_chat_id:null,claimed_at:null,created_at:new Date(now()).toISOString()}});
    await audit(actor,'agent.telegram.link-start','telegram','ok',{botId:c.bot_id});
    return {url:`https://t.me/${c.username}?start=rcc22_${token}`,expiresAt};
  }
  async function confirm(actor) {
    need(actor,'console.agent.use'); stepUp(actor);
    const [c,l,current]=await Promise.all([config(),first('agent_telegram_link',`select=*&${ownerQuery(actor)}`),resolveActor(actor.sub)]);
    if(!l||Date.parse(l.expires_at)<=now()||!l.pending_sender_id||l.bot_id!==c?.bot_id||Number(l.credential_revision)!==Number(current.credentialRevision))throw error(409,'유효한 연결 확인이 없습니다. 연결을 다시 시작해 주세요.');
    privateIdentity({botId:l.bot_id,senderId:l.pending_sender_id,chatId:l.pending_chat_id},c);
    need(current,'console.agent.use');
    const taken=await first('agent_telegram_binding',`select=id,user_id&bot_id=eq.${c.bot_id}&sender_id=eq.${l.pending_sender_id}&status=eq.active`);
    if(taken&&taken.user_id!==actor.sub)throw error(409,'이미 연결된 Telegram 계정입니다.');
    if(!taken)await restRequest('agent_telegram_binding',{method:'POST',body:{user_id:actor.sub,bot_id:l.bot_id,sender_id:l.pending_sender_id,chat_id:l.pending_chat_id,credential_revision:current.credentialRevision}});
    await restRequest('agent_telegram_link',{method:'DELETE',query:ownerQuery(actor),prefer:'return=minimal'});
    await audit(actor,'agent.telegram.link-confirm','telegram','ok',{botId:l.bot_id,senderId:l.pending_sender_id});
    return view(actor);
  }
  async function revoke(actor) {
    need(actor,'console.agent.use');
    await restRequest('agent_telegram_binding',{method:'PATCH',query:`${ownerQuery(actor)}&status=eq.active`,body:{status:'revoked',revoked_at:new Date(now()).toISOString()},prefer:'return=minimal'});
    await restRequest('agent_telegram_link',{method:'DELETE',query:ownerQuery(actor),prefer:'return=minimal'});
    await audit(actor,'agent.telegram.unlink','telegram','ok',{}); return view(actor);
  }
  async function claim(body,c) {
    const who=privateIdentity(body,c), token=String(body.token||'');
    if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw error(400,'연결 코드가 올바르지 않습니다.');
    const query=`token_hash=eq.${digest(token)}&bot_id=eq.${who.bot}&expires_at=gt.${encodeURIComponent(new Date(now()).toISOString())}`;
    const rows=await restRequest('agent_telegram_link',{method:'PATCH',query:`${query}&pending_sender_id=is.null`,body:{pending_sender_id:who.sender,pending_chat_id:who.chat,claimed_at:new Date(now()).toISOString()}});
    const l=rows?.[0]||await first('agent_telegram_link',`select=*&${query}&pending_sender_id=eq.${who.sender}&pending_chat_id=eq.${who.chat}`);
    if(!l)throw error(409,'연결 코드가 만료됐거나 이미 사용됐습니다. RCC에서 다시 시작해 주세요.');
    // Claim alone confers no authority. AAL2 confirmation stays in RCC.
    return {state:'pending-confirmation',message:'RCC의 22 연결 설정에서 Telegram 사용자 식별자를 확인하고 연결을 확정해 주세요.'};
  }
  async function eventFor(body,c,{create=false}={}) {
    const {who,binding,actor}=await bound(body,c);
    if(!Number.isSafeInteger(body.updateId)||body.updateId<0||!Number.isSafeInteger(body.messageId)||body.messageId<1)throw error(400,'잘못된 Telegram 메시지 식별자입니다.');
    const query=`bot_id=eq.${who.bot}&update_id=eq.${body.updateId}`;
    let event=await first('agent_telegram_event',`select=*&${query}`);
    const text=String(body.text||'').trim();
    if(create && (!text||text.length>8000))throw error(400,'메시지는 1~8000자로 입력해 주세요.');
    if(!event && create) {
      await restRequest('agent_telegram_event',{method:'POST',query:'on_conflict=bot_id,update_id',prefer:'resolution=ignore-duplicates,return=minimal',body:{bot_id:who.bot,update_id:body.updateId,message_id:body.messageId,binding_id:binding.id,user_id:actor.sub,request_id:requestId(who.bot,body.updateId,body.messageId),input_session_id:binding.session_id||null,text_digest:digest(text)}});
      event=await first('agent_telegram_event',`select=*&${query}`);
    }
    if(!event)throw error(404,'메시지 실행 기록이 없습니다.');
    if(event.binding_id!==binding.id||event.user_id!==actor.sub||Number(event.message_id)!==body.messageId||(create&&event.text_digest!==digest(text)))throw error(409,'Telegram 메시지 원본 또는 사용자 연결이 달라졌습니다. 같은 메시지를 다시 실행하지 않습니다.');
    return {actor,binding,event,text};
  }
  async function result(body,c) {
    const {actor,event}=await eventFor(body,c);
    const turn=await first('agent_turn',`select=id,session_id,message_id,status&user_id=eq.${encodeURIComponent(actor.sub)}&id=eq.${event.request_id}`);
    if(!turn)return {state:'not-started'};
    if(turn.status==='running')return {state:'running',sessionId:turn.session_id};
    const message=await first('agent_message',`select=content,status&user_id=eq.${encodeURIComponent(actor.sub)}&id=eq.${turn.message_id}&session_id=eq.${turn.session_id}`);
    return {state:turn.status==='complete'?'complete':'failed',text:String(message?.content||'').slice(0,64000),sessionId:turn.session_id,consoleUrl:`${origin}/agent/overview?agentSession=${turn.session_id}`,messageId:turn.message_id};
  }
  async function bridge(req,res,path) {
    const raw=await readRawBody(req);
    if(raw.length>64000)throw error(413,'요청이 너무 큽니다.');
    const verified=verify?.({method:req.method,path,headers:req.headers,body:raw});
    if(!verified?.ok||verified.userHash!==BRIDGE_HASH)throw error(401,'Telegram 연결 인증이 필요합니다.');
    if(req.method!=='POST')throw error(405,'method not allowed');
    let body; try {body=JSON.parse(raw.toString('utf8')||'{}');}catch{throw error(400,'invalid json body');}
    if(!body||Array.isArray(body)||typeof body!=='object')throw error(400,'invalid json body');
    const c=await config();
    if(path===`${BRIDGE}config`) {
      if(!c?.enabled)return send(res,200,{configured:false});
      const checked=new Date(now()).toISOString();
      await restRequest('agent_telegram_connector',{method:'PATCH',query:`id=eq.1&fingerprint=eq.${encodeURIComponent(c.fingerprint)}`,body:{last_seen_at:checked},prefer:'return=minimal'});
      await purge();
      return runtime.withTelegramCredential(c.fingerprint,token=>send(res,200,{...publicConfig(c),botToken:token,allowedSenderIds:c.allowed_senders,consoleUrl:origin}));
    }
    if(path===`${BRIDGE}claim`)return send(res,200,await claim(body,c));
    if(path===`${BRIDGE}result`)return send(res,200,await result(body,c));
    if(path===`${BRIDGE}turn`) {
      const {actor,binding,event,text}=await eventFor(body,c,{create:true});
      // Body and user are resolved here, not accepted from the connector.
      req.headers['x-os-idempotency-key']=event.request_id;
      const refreshActor=async()=>{
        const current=await bound(body,await config());
        if(current.binding.id!==binding.id)throw error(403,'Telegram 사용자 연결이 변경됐습니다.');
        return current.actor;
      };
      const release=bindTransportRequest(req,refreshActor);
      try{return await dispatchChat(req,res,actor,{body:{message:text,sessionId:event.input_session_id||null},refreshActor,onSession:async session=>{
        await restRequest('agent_telegram_binding',{method:'PATCH',query:`id=eq.${binding.id}&status=eq.active`,body:{session_id:session.id},prefer:'return=minimal'});
      }});}finally{release();}
    }
    throw error(404,'unknown Telegram bridge route');
  }
  async function handle(req,res,actor) {
    const path=new URL(req.url,'http://backend.local').pathname;
    if(path!==PREFIX&&!path.startsWith(`${PREFIX}/`))return false;
    if(path.startsWith(BRIDGE)) {await bridge(req,res,path);return true;}
    if(!actor)throw error(401,'RCC 로그인이 필요합니다.');
    if(path===PREFIX&&req.method==='GET') {send(res,200,await view(actor));return true;}
    if(path===`${PREFIX}/config`&&req.method==='PUT') {send(res,200,await configure(actor,await readJson(req)));return true;}
    if(path===`${PREFIX}/link`&&req.method==='POST') {send(res,201,await link(actor));return true;}
    if(path===`${PREFIX}/confirm`&&req.method==='POST') {send(res,200,await confirm(actor));return true;}
    if(path===`${PREFIX}/link`&&req.method==='DELETE') {send(res,200,await revoke(actor));return true;}
    throw error(404,'unknown Telegram route');
  }
  return {handle};
}
module.exports={createAgentTelegram,transportKey,requestId,privateIdentity,BRIDGE_HASH,PREFIX,BRIDGE};
