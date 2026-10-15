#!/usr/bin/env node
'use strict';
// Speech/Telegram transport only. No model gateway, tools or RCC user token here.
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const crypto=require('node:crypto');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const runFile=promisify(execFile);
const {signRequest}=require('../opensphere-console-backend/agent-internal-signature');
const {BRIDGE,BRIDGE_HASH}=require('../opensphere-console-backend/agent-telegram');
const MAX_AUDIO=5*1024*1024,MAX_SECONDS=120,MAX_TEXT=8000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function inbound(update,allowed,now=Date.now()) {
 const m=update?.message;
 if(!Number.isSafeInteger(update?.update_id)||update.update_id<0||!Number.isSafeInteger(m?.message_id)||m.message_id<1||m.from?.is_bot||m.chat?.type!=='private')return null;
 const sender=String(m.from?.id||''),chat=String(m.chat?.id||'');
 if(!/^[1-9][0-9]{0,19}$/.test(sender)||sender!==chat||!allowed.includes(sender))return null;
 if(!Number.isFinite(m.date)||Math.abs(now/1000-m.date)>86400)return null;
 const text=typeof m.text==='string'?m.text.trim():'';const audio=m.voice||m.audio||null;
 if(!text&&!audio)return null;
 const who={senderId:sender,chatId:chat,updateId:update.update_id,messageId:m.message_id};
 if(text)return {...who,text:text.slice(0,MAX_TEXT),voice:false};
 if(!Number.isFinite(audio.duration)||audio.duration<0||audio.duration>MAX_SECONDS||(audio.file_size!==undefined&&(!Number.isInteger(audio.file_size)||audio.file_size<1||audio.file_size>MAX_AUDIO))||!/^[A-Za-z0-9_-]{1,256}$/.test(audio.file_id||''))return {...who,text:'',voice:true,rejected:'음성은 2분 이내, 5 MB 이하로 보내 주세요.'};
 return {...who,text:'',voice:true,fileId:audio.file_id};
}
function speakable(text) {
 return String(text||'').replace(/\[\[[\s\S]*?\]\]/g,'').replace(/```[\s\S]*?(?:```|$)/g,' 코드 내용은 RCC 화면에서 확인해 주세요. ').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/https?:\/\/\S+/g,' 링크 ').replace(/[#*_`>|]/g,' ').replace(/\s+/g,' ').trim().slice(0,3000);
}
function replyParts(result) {
 const text=String(result.text||'').trim();const url=result.consoleUrl;
 const footer=url?`\n\nRCC에서 대화·추가 인증·변경 승인: ${url}`:'';
 const body=(text||'22의 답변을 완료하지 못했습니다. RCC에서 실행 상태를 확인해 주세요.').slice(0,12000)+(text.length>12000?'\n(전체 답변은 RCC에서 확인해 주세요.)':'')+footer;
 const chunks=[];for(let i=0;i<body.length;i+=3500)chunks.push(body.slice(i,i+3500));return chunks;
}
function atomicJson(file,value) {
 const tmp=`${file}.${process.pid}.tmp`;const fd=fs.openSync(tmp,'w',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,file);fs.chmodSync(file,0o600);
}
function loadProtected(file) {
 const st=fs.statSync(file);if(!st.isFile()||(st.mode&0o077)!==0||st.uid!==process.getuid())throw Error('protected-file-permissions');return fs.readFileSync(file,'utf8');
}
function validateConfig(config) {
 const origin=new URL(config.rccOrigin);
 if(origin.protocol!=='https:'||origin.origin!==config.rccOrigin||origin.username||origin.password)throw Error('invalid-rcc-origin');
 for(const name of ['stateDir','transportKeyFile','whisperPath','ffmpegPath','nodePath'])if(!path.isAbsolute(config[name]||''))throw Error(`invalid-${name}`);
 if(config.ttsVoice!=='Yuna')throw Error('unapproved-korean-voice');
 return config;
}
async function limitedAudio(response) {
 if(!response.ok||Number(response.headers.get('content-length')||0)>MAX_AUDIO)throw Error('audio-download-rejected');
 let length=0;const chunks=[];for await(const chunk of response.body){length+=chunk.length;if(length>MAX_AUDIO)throw Error('audio-too-large');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);
}
class Worker {
 constructor(config,{fetchImpl=fetch,run=runFile,delay=sleep,now=()=>Date.now()}={}) {
  this.config=validateConfig(config);this.fetch=fetchImpl;this.run=run;this.delay=delay;this.now=now;
  this.key=loadProtected(config.transportKeyFile).trim();if(!/^[0-9a-f]{64}$/.test(this.key))throw Error('invalid-transport-key');
  fs.mkdirSync(config.stateDir,{recursive:true,mode:0o700});fs.chmodSync(config.stateDir,0o700);
  this.cursorFile=path.join(config.stateDir,'cursor.json');this.cursor=fs.existsSync(this.cursorFile)?JSON.parse(loadProtected(this.cursorFile)):{offset:0};this.remote=null;
 }
 status(state,extra={}){process.stdout.write(JSON.stringify({at:new Date(this.now()).toISOString(),component:'rcc22-telegram-voice',state,...extra})+'\n');}
 async bridge(action,body={},timeout=20000) {
  const p=BRIDGE+action,raw=JSON.stringify(body);
  let response;try{response=await this.fetch(this.config.rccOrigin+p,{method:'POST',headers:{'content-type':'application/json',...signRequest(this.key,{method:'POST',path:p,userHash:BRIDGE_HASH,body:raw,now:this.now()})},body:raw,signal:AbortSignal.timeout(timeout)});}catch{throw Object.assign(Error('rcc-transport-unavailable'),{code:0});}
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Object.assign(Error(typeof data.error==='string'?data.error.slice(0,300):'rcc-request-rejected'),{code:response.status});}
  if(response.headers.get('content-type')?.includes('text/event-stream')){let bytes=0;for await(const chunk of response.body){bytes+=chunk.length;if(bytes>2*1024*1024)throw Error('agent-stream-too-large');}return {streamed:true};}
  return response.json();
 }
 async telegram(method,body={},file=null) {
  const allowed=['getMe','getWebhookInfo','getUpdates','getFile','sendMessage','sendVoice'];if(!allowed.includes(method))throw Error('telegram-method-denied');
  const form=file?new FormData():null;if(form){for(const [k,v]of Object.entries(body))form.set(k,String(v));form.set('voice',new Blob([file],{type:'audio/ogg'}),'reply.ogg');}
  let r;try{r=await this.fetch(`https://api.telegram.org/bot${this.remote.botToken}/${method}`,{method:'POST',headers:form?{}:{'content-type':'application/json'},body:form||JSON.stringify(body),signal:AbortSignal.timeout(method==='getUpdates'?35000:45000)});}catch{throw Error('telegram-delivery-unconfirmed');}
  const value=await r.json().catch(()=>({}));if(!r.ok||value.ok!==true)throw Error('telegram-request-rejected');return value.result;
 }
 async refresh() {
  const r=await this.bridge('config');if(!r.configured){this.remote=null;return false;}
  if(!/^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$/.test(r.botToken||'')||!Array.isArray(r.allowedSenderIds))throw Error('invalid-connector-config');
  const changed=this.remote?.botToken!==r.botToken;this.remote=r;
  if(changed){try{const bot=await this.telegram('getMe'),hook=await this.telegram('getWebhookInfo');
    if(String(bot.id)!==r.botId||bot.username!==r.botUsername||!bot.is_bot||hook.url){this.remote=null;throw Error('dedicated-bot-validation-failed');}
    if(this.cursor.botId&&this.cursor.botId!==r.botId)this.cursor.offset=0;
    this.cursor.botId=r.botId;atomicJson(this.cursorFile,this.cursor);
   }catch(e){this.remote=null;throw e;}
  }return true;
 }
 jobFile(job){return path.join(this.config.stateDir,`event-${job.botId}-${job.updateId}.json`);}
 save(job){job.updatedAt=this.now();atomicJson(this.jobFile(job),job);}
 async transcribe(job) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rcc22-audio-'));fs.chmodSync(dir,0o700);
  try{
   const meta=await this.telegram('getFile',{file_id:job.fileId});
   if(!/^[A-Za-z0-9_./-]{1,240}$/.test(meta.file_path||'')||meta.file_path.split('/').includes('..'))throw Error('invalid-telegram-file');
   let response;try{response=await this.fetch(`https://api.telegram.org/file/bot${this.remote.botToken}/${meta.file_path}`,{signal:AbortSignal.timeout(20000)});}catch{throw Error('audio-download-failed');}
   const bytes=await limitedAudio(response);
   // Telegram recorded voice is Ogg/Opus. Refuse playlists or other local-file
   // reference formats before handing untrusted media to the decoder.
   if(bytes.subarray(0,4).toString('ascii')!=='OggS')throw Error('recorded-voice-format-required');
   const input=path.join(dir,'voice.ogg'),wav=path.join(dir,'voice.wav');fs.writeFileSync(input,bytes,{mode:0o600});
   await this.run(this.config.ffmpegPath,['-nostdin','-hide_banner','-loglevel','error','-y','-protocol_whitelist','file,pipe','-i',input,'-t',String(MAX_SECONDS),'-ar','16000','-ac','1',wav],{timeout:30000,maxBuffer:64*1024});
   await this.run(this.config.whisperPath,[wav,'--model','small','--language','ko','--task','transcribe','--fp16','False','--threads','3','--output_format','json','--output_dir',dir,'--verbose','False','--condition_on_previous_text','False'],{timeout:120000,maxBuffer:128*1024,env:{...process.env,OMP_NUM_THREADS:'3',OPENBLAS_NUM_THREADS:'3'}});
   const value=JSON.parse(fs.readFileSync(path.join(dir,'voice.json'),'utf8'));const text=String(value.text||'').trim().slice(0,MAX_TEXT);
   if(!text)throw Error('no-speech-recognized');job.text=text;job.phase='agent';this.save(job);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 async synthesize(text) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rcc22-reply-'));fs.chmodSync(dir,0o700);
  try{const input=path.join(dir,'text.txt'),aiff=path.join(dir,'reply.aiff'),ogg=path.join(dir,'reply.ogg');
   fs.writeFileSync(input,speakable(text),{mode:0o600});
   await this.run('/usr/bin/say',['-v',this.config.ttsVoice,'-f',input,'-o',aiff],{timeout:60000,maxBuffer:64*1024});
   await this.run(this.config.ffmpegPath,['-nostdin','-hide_banner','-loglevel','error','-y','-protocol_whitelist','file,pipe','-i',aiff,'-c:a','libopus','-b:a','32k','-vbr','on',ogg],{timeout:30000,maxBuffer:64*1024});
   const bytes=fs.readFileSync(ogg);if(bytes.length>MAX_AUDIO)throw Error('reply-audio-too-large');return bytes;
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 async completeTurn(job) {
  const who={botId:job.botId,senderId:job.senderId,chatId:job.chatId,updateId:job.updateId,messageId:job.messageId};
  for(let attempt=0;attempt<70;attempt++){
   let result;
   try{result=await this.bridge('result',who);}catch(e){if(e.code===404)result={state:'not-started'};else throw e;}
   if(['complete','failed'].includes(result.state)){job.result=result;job.phase='reply';this.save(job);return;}
   if(result.state==='not-started'){
    try{await this.bridge('turn',{...who,text:job.text},330000);}catch(e){if(e.code&&e.code!==409&&e.code<500)throw e;}
   }
   await this.delay(3000);
  }
  throw Object.assign(Error('agent-result-pending'),{pending:true});
 }
 async reply(job,textParts,voiceText=null) {
  job.replyIndex||=0;
  for(;job.replyIndex<textParts.length;job.replyIndex++){
   job.phase='text-sending';this.save(job);
   const message=await this.telegram('sendMessage',{chat_id:job.chatId,text:textParts[job.replyIndex],reply_parameters:{message_id:job.messageId,allow_sending_without_reply:true},link_preview_options:{is_disabled:true}});
   job.sentIds||=[];job.sentIds.push(message.message_id);job.phase='reply';this.save({...job,replyIndex:job.replyIndex+1});
  }
  if(voiceText&&job.voice){let bytes;try{bytes=await this.synthesize(voiceText);}catch{job.voiceError='synthesis-failed';}
   if(bytes){job.phase='voice-sending';this.save(job);
   const m=await this.telegram('sendVoice',{chat_id:job.chatId,reply_parameters:JSON.stringify({message_id:job.messageId,allow_sending_without_reply:true})},bytes);
   job.voiceMessageId=m.message_id;
   }
  }
  job.phase='done';delete job.fileId;delete job.text;delete job.result;this.save(job);
 }
 async processJob(job) {
  if(['done','delivery-unknown','expired'].includes(job.phase))return;
  // Telegram has no send idempotency key. Never repeat an ambiguous delivery.
  if(['text-sending','voice-sending'].includes(job.phase)){job.phase='delivery-unknown';delete job.text;delete job.result;this.save(job);this.status('delivery-unknown',{updateId:job.updateId});return;}
  if(this.now()-job.createdAt>86400000){job.phase='expired';this.save(job);return;}
  if(job.botId!==this.remote.botId||!this.remote.allowedSenderIds.includes(job.senderId)){job.phase='expired';this.save(job);return;}
  if(job.phase==='received'){
   if(job.rejected){await this.reply(job,[job.rejected]);return;}
   const start=/^\/start(?:@[A-Za-z0-9_]+)?\s+rcc22_([A-Za-z0-9_-]{43})$/.exec(job.text||'');
   if(start){const r=await this.bridge('claim',{botId:job.botId,senderId:job.senderId,chatId:job.chatId,token:start[1]});delete job.text;job.notice=r.message;job.phase='notice';this.save(job);}
   else if(/^\/(start|help)(?:@[A-Za-z0-9_]+)?$/.test(job.text||'')){delete job.text;job.notice=`22 전용 대화입니다. RCC의 22 연결 설정에서 내 Telegram을 연결한 뒤 글 또는 한국어 음성 메시지를 보내 주세요.\n${this.config.rccOrigin}`;job.phase='notice';this.save(job);}
   else if(job.voice){await this.transcribe(job);}else{job.phase='agent';this.save(job);}
  }
  if(job.phase==='notice'){await this.reply(job,[job.notice]);return;}
  if(job.phase==='agent')await this.completeTurn(job);
  if(job.phase==='reply')await this.reply(job,replyParts(job.result),job.result.state==='complete'?job.result.text:null);
 }
 async processSafely(job){
  try{await this.processJob(job);}catch(e){
   if(['text-sending','voice-sending'].includes(job.phase)){
    job.phase='delivery-unknown';delete job.text;delete job.result;this.save(job);this.status('delivery-unknown',{updateId:job.updateId});return;
   }
   if(e.pending)throw e;
   if(job.phase==='received'&&job.voice){
    job.phase='notice';job.notice='한국어 음성을 인식하지 못했습니다. 조용한 곳에서 2분 이내로 다시 녹음하거나 글로 보내 주세요.';delete job.fileId;delete job.text;this.save(job);
    return this.reply(job,[job.notice]);
   }
   if(e.code>=400&&e.code<500){
    job.phase='notice';job.notice=`RCC 계정 연결 또는 권한을 확인해야 합니다. RCC의 22 연결 설정에서 확인해 주세요.\n${this.config.rccOrigin}`;delete job.text;this.save(job);return this.reply(job,[job.notice]);
   }
   throw e;
  }
 }
 clean(){
  const files=fs.readdirSync(this.config.stateDir).filter(n=>/^event-[0-9]+-[0-9]+\.json$/.test(n));
  const sorted=files.map(file=>({file,at:fs.statSync(path.join(this.config.stateDir,file)).mtimeMs})).sort((a,b)=>b.at-a.at);
  for(let i=0;i<sorted.length;i++){const full=path.join(this.config.stateDir,sorted[i].file);try{const j=JSON.parse(loadProtected(full));if(['done','delivery-unknown','expired'].includes(j.phase)&&(this.now()-j.updatedAt>86400000||i>=200))fs.unlinkSync(full);}catch{/* do not delete malformed state */}}
 }
 async tick(){
  if(!await this.refresh()){this.status('waiting-for-dedicated-bot');return;}
  const files=fs.readdirSync(this.config.stateDir).filter(n=>/^event-[0-9]+-[0-9]+\.json$/.test(n)).sort((a,b)=>Number(a.split('-')[2].split('.')[0])-Number(b.split('-')[2].split('.')[0]));
  for(const file of files){const job=JSON.parse(loadProtected(path.join(this.config.stateDir,file)));await this.processSafely(job);}
  const updates=await this.telegram('getUpdates',{offset:this.cursor.offset,limit:10,timeout:20,allowed_updates:['message']});
  for(const update of updates){if(!Number.isSafeInteger(update?.update_id))continue;const item=inbound(update,this.remote.allowedSenderIds,this.now());
   if(item){const job={...item,botId:this.remote.botId,createdAt:this.now(),phase:'received'};const file=this.jobFile(job);
    if(!fs.existsSync(file))this.save(job);
    // Advance only after durable receipt. Restart recovers the same update.
    this.cursor.offset=Math.max(this.cursor.offset,update.update_id+1);atomicJson(this.cursorFile,this.cursor);
    await this.processSafely(JSON.parse(loadProtected(file)));
   }else{this.cursor.offset=Math.max(this.cursor.offset,update.update_id+1);atomicJson(this.cursorFile,this.cursor);}
  }this.clean();
 }
 async loop(once=false){
  this.status('started');do{try{await this.tick();if(!this.remote&&!once)await this.delay(30000);}catch(e){
   // Never log URL-bearing fetch/child_process errors, response bodies, text or credentials.
   this.status(e.pending?'waiting-for-agent-result':'connection-or-job-error',{httpStatus:Number(e.code)||null});
   if(!once)await this.delay(30000);else throw Error(e.pending?'agent-result-pending':'worker-check-failed');
  }}while(!once);
 }
}
if(require.main===module){
 const file=process.argv[process.argv.indexOf('--config')+1];
 try{if(!file||!process.argv.includes('--config'))throw Error('config-required');const worker=new Worker(JSON.parse(loadProtected(file)));worker.loop(process.argv.includes('--once')).catch(()=>{process.exitCode=1;});}
 catch{process.stderr.write('RCC22 voice worker configuration unavailable.\n');process.exitCode=1;}
}
module.exports={Worker,inbound,speakable,replyParts,atomicJson,validateConfig,loadProtected,limitedAudio};
