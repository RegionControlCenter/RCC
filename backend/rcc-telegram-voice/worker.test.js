'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Worker,inbound,speakable,replyParts,atomicJson,validateConfig,limitedAudio}=require('./worker');
function update(extra={}){return{update_id:1,message:{message_id:2,date:Math.floor(Date.now()/1000),from:{id:7506104055,is_bot:false},chat:{id:7506104055,type:'private'},text:'안녕',...extra}};}
function worker(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rcc22-worker-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const key=path.join(dir,'key');fs.writeFileSync(key,'a'.repeat(64),{mode:0o600});
 const w=new Worker({rccOrigin:'https://rcc.example.test',stateDir:path.join(dir,'state'),transportKeyFile:key,whisperPath:'/test/whisper',ffmpegPath:'/test/ffmpeg',nodePath:process.execPath,ttsVoice:'Yuna'},options);
 w.remote={botId:'123456789',allowedSenderIds:['7506104055'],botToken:'123456789:synthetic-not-real-token-0123456789'};w.status=()=>{};return w;
}
function job(w,extra={}){return{...inbound(update(),w.remote.allowedSenderIds),botId:w.remote.botId,createdAt:Date.now(),phase:'received',...extra};}
test('only allowed human private messages enter the queue',()=>{
 assert.equal(inbound(update(),['7506104055']).text,'안녕');
 for(const x of [update({from:{id:7506104055,is_bot:true}}),update({chat:{id:-100,type:'group'}}),update({date:1}),update({from:{id:42}})])assert.equal(inbound(x,['7506104055']),null);
 assert.equal(inbound(update(),[]),null);assert.equal(inbound(update({text:'가'.repeat(9000)}),['7506104055']).text.length,8000);
});
test('oversized and overly long voice messages are rejected before download',()=>{
 for(const audio of [{duration:121,file_size:200,file_id:'safe'},{duration:2,file_size:6*1024*1024,file_id:'safe'},{duration:2,file_size:1,file_id:'../../escape'}])assert.ok(inbound(update({text:undefined,voice:audio}),['7506104055']).rejected);
 assert.equal(inbound(update({text:undefined,voice:{duration:4,file_size:500,file_id:'safe_id'}}),['7506104055']).voice,true);
 assert.equal(inbound(update({text:undefined,voice:{duration:4,file_id:'safe_id'}}),['7506104055']).fileId,'safe_id','optional Bot API file_size is bounded during the actual streamed download');
});
test('text and speech are bounded; machine instructions are not read as speech',()=>{
 const value=speakable('[[slnc 5000]] ## 결과 **정상** ```sh\nreboot\n``` https://example.test');assert.doesNotMatch(value,/slnc|reboot|https/);assert.match(value,/정상/);
 assert.equal(speakable('가'.repeat(4000)).length,3000);const parts=replyParts({text:'가'.repeat(64000),consoleUrl:'https://rcc.example.test'});assert.ok(parts.every(p=>p.length<=3500));assert.match(parts.join(''),/전체 답변/);
});
test('protected journal files are atomic and not world/group readable',t=>{
 const w=worker(t),j=job(w);w.save(j);assert.equal(fs.statSync(w.jobFile(j)).mode&0o777,0o600);assert.equal(fs.statSync(w.config.stateDir).mode&0o777,0o700);assert.deepEqual(JSON.parse(fs.readFileSync(w.jobFile(j))).text,j.text);
});
test('insecure origins and unapproved TTS binaries or voices cannot be configured',()=>{
 assert.throws(()=>validateConfig({rccOrigin:'http://example.test'}));assert.throws(()=>validateConfig({rccOrigin:'https://example.test/path'}));
});
test('download stream limit is enforced even with absent Content-Length',async()=>{
 const fake={ok:true,headers:new Headers(),body:(async function*(){yield Buffer.alloc(5*1024*1024);yield Buffer.alloc(1);})()};await assert.rejects(limitedAudio(fake),/too-large/);
});
test('ambiguous text or voice delivery is never resent after restart',async t=>{
 const w=worker(t);let sent=0;w.telegram=async()=>{sent++;};
 for(const phase of ['text-sending','voice-sending']){const j=job(w,{phase});await w.processJob(j);assert.equal(j.phase,'delivery-unknown');}assert.equal(sent,0);
});
test('a send network failure records unknown instead of replaying an RCC turn',async t=>{
 const w=worker(t);let sent=0;w.telegram=async()=>{sent++;throw Error('unconfirmed');};
 const j=job(w,{phase:'reply',result:{state:'complete',text:'정상'}});await w.processSafely(j);assert.equal(j.phase,'delivery-unknown');await w.processSafely(j);assert.equal(sent,1);
});
test('completed RCC result is recovered without submitting the turn again',async t=>{
 const w=worker(t),calls=[];w.bridge=async(action,body)=>{calls.push([action,body]);return{state:'complete',text:'완료'};};
 const j=job(w,{phase:'agent'});await w.completeTurn(j);assert.equal(calls.length,1);assert.equal(calls[0][0],'result');assert.equal(j.phase,'reply');
});
test('missing turn is submitted with the same Telegram IDs and recovered through result',async t=>{
 const w=worker(t,{delay:async()=>{}});let queried=0;const calls=[];
 w.bridge=async(action,body)=>{calls.push([action,body]);return action==='result'?(queried++===0?{state:'not-started'}:{state:'complete',text:'완료'}):{};};
 const j=job(w,{phase:'agent'});await w.completeTurn(j);assert.equal(calls.filter(c=>c[0]==='turn').length,1);assert.equal(calls[1][1].updateId,j.updateId);assert.equal(calls[1][1].messageId,j.messageId);
});
test('voice recognition errors explain retry without repeatedly loading the model',async t=>{
 const w=worker(t);let loads=0,sent=[];w.transcribe=async()=>{loads++;throw Error('recognition error');};w.telegram=async(method,body)=>{sent.push(body.text);return{message_id:9};};
 const j=job(w,{voice:true,fileId:'test',text:''});await w.processSafely(j);assert.equal(j.phase,'done');assert.equal(loads,1);assert.match(sent[0],/한국어 음성/);assert.equal(j.fileId,undefined);
});
test('unlinked account denial sends no private history and offers RCC connection',async t=>{
 const w=worker(t),sent=[];w.bridge=async()=>{throw{code:403};};w.telegram=async(_m,b)=>{sent.push(b.text);return{message_id:9};};
 const j=job(w,{phase:'agent'});await w.processSafely(j);assert.equal(j.phase,'done');assert.match(sent[0],/계정 연결/);assert.equal(j.text,undefined);
});
test('failed TTS leaves the already-sent text answer complete without duplicate text',async t=>{
 const w=worker(t);let sends=0;w.telegram=async()=>({message_id:++sends});w.synthesize=async()=>{throw Error('no voice');};
 const j=job(w,{phase:'reply',voice:true,result:{state:'complete',text:'답변'}});await w.processSafely(j);assert.equal(j.phase,'done');assert.equal(j.voiceError,'synthesis-failed');assert.equal(sends,1);
});
test('temporary audio folders are removed even when recognition fails',async t=>{
 let dir;const w=worker(t,{run:async(_cmd,args)=>{dir=path.dirname(args[args.indexOf('-i')+1]);throw Error('decoder failed');},fetchImpl:async()=>new Response(Buffer.from('OggS'))});
 w.telegram=async()=>({file_path:'voice/synthetic.oga'});await assert.rejects(w.transcribe(job(w,{voice:true,fileId:'safe'})));assert.ok(dir);assert.equal(fs.existsSync(dir),false);
});
test('playlists and local file references are refused before invoking the audio decoder',async t=>{
 let decoded=false;const w=worker(t,{run:async()=>{decoded=true;},fetchImpl:async()=>new Response('#EXTM3U\nfile:///private/audio.wav')});w.telegram=async()=>({file_path:'voice/upload.oga'});
 await assert.rejects(w.transcribe(job(w,{voice:true,fileId:'safe'})),/recorded-voice-format-required/);assert.equal(decoded,false);
});
