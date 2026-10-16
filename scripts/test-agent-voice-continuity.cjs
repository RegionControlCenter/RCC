const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const out=process.env.RCC_VOICE_QA_OUT||path.join(root,'.artifacts/voice-continuity');fs.mkdirSync(out,{recursive:true});
const {build}=require(root+'/node_modules/esbuild');
const{chromium}=require(process.env.RCC_PLAYWRIGHT_MODULE||'playwright-core');
const entry=`
import '@angular/compiler';
import{Component,inject,signal}from'@angular/core';
import{bootstrapApplication}from'@angular/platform-browser';
import{provideRouter}from'@angular/router';
import{AgentChatStore}from'./src/app/core/agent-chat.store';
import{AgentVoiceService}from'./src/app/core/agent-voice.service';
import{AgentService}from'./src/app/core/agent.service';
import{AuthService}from'./src/app/core/auth.service';
import{AuthStepUpService}from'./src/app/core/auth-step-up.service';
import{OsAgentComposer}from'./src/app/os/os-agent-composer';
const recognizers=[],utterances=[],timers=new Map();let starts=0,aborts=0,stops=0,seq=9000000;
class Recognition{
 onresult=null;onerror=null;onend=null;
 constructor(){recognizers.push(this)}
 start(){starts++;this.onstart?.()}stop(){stops++;this.onend?.()}abort(){aborts++;this.onend?.()}
 results=[];final(text){const index=this.results.length;this.results.push({isFinal:true,0:{transcript:text}});this.onresult?.({resultIndex:index,results:this.results})}
}
Object.defineProperty(window,'SpeechRecognition',{configurable:true,value:Recognition});
Object.defineProperty(window,'webkitSpeechRecognition',{configurable:true,value:Recognition});
Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{getVoices:()=>[],speak:u=>utterances.push(u),cancel(){}}});
const timeout=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);let clock=0;
window.setTimeout=(fn,delay,...args)=>{if([250,500,1000,1500,2000,4000,60000].includes(delay)){const id=++seq;timers.set(id,{at:clock+delay,fn:()=>fn(...args)});return id}return timeout(fn,delay,...args)};
const advance=ms=>{const until=clock+ms;let count=0;while(true){const next=[...timers].filter(([,v])=>v.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;if(count++>100)throw Error('unbounded timers');clock=next[1].at;timers.delete(next[0]);next[1].fn()}clock=until};
window.clearTimeout=id=>timers.delete(id)||clear(id);
let hidden=false;Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
const session='00000000-0000-4000-8000-000000000001';
let calls=0,chatGate=null;const auth={user:signal('fixture-audit-user'),subject:signal('fixture-audit-subject')};
const agent={health:signal({status:'ok'}),probe:async()=>({status:'ok'}),sessions:async()=>[],session:async()=>({messages:[],evidence:[],proposals:[],executions:[],routing:[]}),chat:async(text,id,signal,emit)=>{calls++;if(chatGate)await chatGate;emit({type:'session',sessionId:session,messageId:session});emit({type:'delta',text:'정상 응답입니다.'});emit({type:'done'})}};
class Root{
 store=inject(AgentChatStore);voice=inject(AgentVoiceService);show=signal(true);
 constructor(){const self=this;window.audit={store:this.store,voice:this.voice,last:()=>recognizers.at(-1),utterance:()=>utterances.at(-1),counts:()=>({starts,aborts,stops}),state:()=>({phase:self.voice.state().phase,conversation:self.voice.conversation(),draft:self.store.draft}),reset:()=>{this.store.busy.set(false);this.store.newChat();this.store.draft='';this.voice.reset();recognizers.length=0;utterances.length=0;starts=aborts=stops=calls=0;chatGate=null;this.show.set(true)},advance,calls:()=>calls,switchUser:()=>auth.user.set('different-user'),holdChat:()=>{let release;chatGate=new Promise(r=>release=r);return release},hide:()=>{hidden=true;document.dispatchEvent(new Event('visibilitychange'))},showAgain:()=>{hidden=false;document.dispatchEvent(new Event('visibilitychange'))},close:()=>this.show.set(false)}}
}
Component({selector:'qa-root',imports:[OsAgentComposer],template:'@if(show()){<os-agent-composer/>}'})(Root);
bootstrapApplication(Root,{providers:[provideRouter([]),{provide:AgentService,useValue:agent},{provide:AuthService,useValue:auth},{provide:AuthStepUpService,useValue:{cancel(){},withStepUp:async(fn)=>fn()}}]}).then(()=>window.ready=true).catch(e=>window.failure=String(e));
`;
(async()=>{
 const bundle=await build({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',tsconfig:root+'/tsconfig.json',logLevel:'silent'});
 const browser=await chromium.launch({headless:true,...(process.env.RCC_CHROME_EXECUTABLE?{executablePath:process.env.RCC_CHROME_EXECUTABLE}:{})});
 const results=[];
 try{
  const page=await browser.newPage();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://pol-mic-audit.invalid/**',r=>r.fulfill({contentType:'text/html',body:'<html lang="ko"><head><base href="/"></head><body><qa-root/></body></html>'}));
  await page.goto('https://pol-mic-audit.invalid/');await page.addScriptTag({content:bundle.outputFiles[0].text});await page.waitForFunction(()=>window.ready||window.failure);assert.equal(await page.evaluate(()=>window.failure),undefined);await page.waitForFunction(()=>window.audit.store.restored==='fixture-audit-user');
  assert.equal(await page.evaluate(()=>audit.counts().starts),0);results.push({name:'microphone never starts before an explicit action'});
  const scenario=async(name,run)=>{await page.evaluate(()=>audit.reset());await page.waitForFunction(()=>document.querySelector('os-agent-composer'));await run();const state=await page.evaluate(()=>({state:audit.state(),counts:audit.counts()}));results.push({name,...state});console.log(JSON.stringify(results.at(-1)));};
  await scenario('multiple dictation sentences accumulate without sending or stopping',async()=>{
   await page.getByRole('button',{name:'마이크 입력',exact:true}).click();
   const r=await page.evaluate(()=>{const rec=audit.last();rec.final('첫 문장');rec.final('다음 문장');return{...audit.state(),continuous:rec.continuous,calls:audit.calls(),...audit.counts()}});
   assert.equal(r.continuous,true);assert.equal(r.phase,'listening');assert.equal(r.draft,'첫 문장 다음 문장');assert.equal(r.calls,0);assert.equal(r.aborts,0);
  });
  await scenario('normal end reconnects dictation and shows its real state',async()=>{
   await page.evaluate(()=>{audit.store.startDictation();audit.last().onend()});await page.getByText('음성 인식을 다시 연결하는 중…',{exact:true}).waitFor();
   const r=await page.evaluate(()=>{audit.advance(250);audit.last().final('계속 입력');return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'listening');assert.equal(r.starts,2);assert.equal(r.draft,'계속 입력');
  });
  await scenario('no-speech preserves conversation and restarts exactly once',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();const old=audit.last();old.onerror({error:'no-speech'});audit.advance(250);old.onend();return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'listening');assert.equal(r.conversation,true);assert.equal(r.starts,2);
  });
  await scenario('60-second session limit rotates rather than disabling input',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.advance(60000);const reconnect=audit.state().phase;audit.advance(250);return{reconnect,...audit.state(),...audit.counts()}});assert.equal(r.reconnect,'reconnecting');assert.equal(r.phase,'listening');assert.equal(r.conversation,true);assert.equal(r.starts,2);
  });
  await scenario('finish during reconnect never turns the microphone back on',async()=>{
   const r=await page.evaluate(()=>{audit.store.startDictation();audit.last().final('보존할 입력');audit.last().onend();audit.voice.finish();audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'idle');assert.equal(r.starts,1);assert.equal(r.draft,'보존할 입력');
  });
  await scenario('successful reply read-out starts the next turn without duplicate sends',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();const old=audit.last();old.final('상태 알려줘');old.final('중복 금지')});await page.waitForFunction(()=>audit.state().phase==='speaking');
   const r=await page.evaluate(()=>{audit.utterance().onend();audit.utterance().onend();return{...audit.state(),calls:audit.calls(),...audit.counts()}});assert.equal(r.phase,'listening');assert.equal(r.conversation,true);assert.equal(r.starts,2);assert.equal(r.calls,1);
  });
  await scenario('failed reply playback returns to listening and shows a notice',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().final('상태 알려줘')});await page.waitForFunction(()=>audit.state().phase==='speaking');
   const r=await page.evaluate(()=>{audit.utterance().onerror();return{...audit.state(),notice:audit.voice.playbackNotice(),...audit.counts()}});assert.equal(r.phase,'listening');assert.equal(r.conversation,true);assert.equal(r.starts,2);assert.match(r.notice,/화면/);
   await page.getByText('답변을 읽지 못했습니다. 화면의 답변을 확인해 주세요.',{exact:true}).waitFor();
  });
  await scenario('muting playback preserves voice conversation and rejects late callbacks',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().final('상태 알려줘')});await page.waitForFunction(()=>audit.state().phase==='speaking');
   const r=await page.evaluate(()=>{audit.store.toggleReadReplies();audit.utterance().onend();return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'listening');assert.equal(r.conversation,true);assert.equal(r.starts,2);
   await page.evaluate(()=>audit.last().final('다음 질문'));await page.waitForFunction(()=>audit.counts().starts===3);assert.equal(await page.evaluate(()=>audit.state().phase),'listening');
  });
  await scenario('busy durable status cannot lose the pending next listening turn',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().final('상태 알려줘')});await page.waitForFunction(()=>audit.state().phase==='speaking');
   await page.evaluate(()=>{audit.store.busy.set(true);audit.utterance().onend()});await page.getByText('폴의 답변을 기다리는 중… 마이크는 잠시 쉽니다.',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>audit.counts().starts),1);await page.evaluate(()=>audit.store.busy.set(false));await page.waitForFunction(()=>audit.state().phase==='listening');assert.equal(await page.evaluate(()=>audit.counts().starts),2);
  });
  await scenario('permission refusal stops without any automatic re-prompt',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().onerror({error:'not-allowed'});audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'error');assert.equal(r.conversation,false);assert.equal(r.starts,1);
  });
  await scenario('repeated service network failure is bounded',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().onerror({error:'network'});audit.advance(250);audit.last().onerror({error:'network'});audit.advance(500);audit.last().onerror({error:'network'});audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'error');assert.equal(r.conversation,false);assert.equal(r.starts,3);
  });
  await scenario('hiding a tab cancels reconnect and showing it never auto-starts',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().onend();audit.hide();audit.showAgain();audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'idle');assert.equal(r.conversation,false);assert.equal(r.starts,1);
  });
  await scenario('new conversation cancels pending recognition and preserves stopped state',async()=>{
   const r=await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().onend();audit.store.newChat();audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'idle');assert.equal(r.conversation,false);assert.equal(r.starts,1);
  });
  await scenario('switching users invalidates old recognition and all pending retries',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();window.oldRecognition=audit.last();audit.last().onend();audit.switchUser()});await page.waitForFunction(()=>audit.store.restored==='different-user');
   const r=await page.evaluate(()=>{audit.advance(120000);window.oldRecognition.final('다른 사용자에게 전달 금지');return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'idle');assert.equal(r.conversation,false);assert.equal(r.starts,1);assert.equal(r.draft,'');
  });
  await scenario('closing the composer cancels reconnect and leaves capture stopped',async()=>{
   await page.evaluate(()=>{audit.store.toggleVoiceConversation();audit.last().onend();audit.close()});await page.waitForFunction(()=>!document.querySelector('os-agent-composer'));
   const r=await page.evaluate(()=>{audit.advance(120000);return{...audit.state(),...audit.counts()}});assert.equal(r.phase,'idle');assert.equal(r.conversation,false);assert.equal(r.starts,1);
  });
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'browser-checks.json'),JSON.stringify({isolatedBrowser:true,simulatedSpeechEvents:true,realMicrophoneAccessed:false,sourceFilesChanged:true,scenarios:results,errors},null,2)+'\n');console.log('Verified scenarios: '+results.length);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
