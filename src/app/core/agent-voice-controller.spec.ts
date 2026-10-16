import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentVoiceController, appendDictation, spokenReply, type RecognitionLike, type VoiceState } from './agent-voice-controller.ts';

function fixture(extra = {}) {
  const heard: string[] = [], states: VoiceState[] = [];
  let starts = 0, stops = 0, aborts = 0, spoken = '', done = () => {}, fail = () => {};
  let time = 0, sequence = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const records: RecognitionLike[] = [];
  const makeRec = (): RecognitionLike => ({ lang:'', interimResults:false, continuous:true, maxAlternatives:0,
    onresult:null, onerror:null, onend:null, onstart:null,
    start(){starts++; this.onstart?.();}, stop(){stops++; this.onend?.();}, abort(){aborts++; this.onend?.();} });
  const initial = makeRec();
  const c = new AgentVoiceController({ secure:true, recognition:()=>{const rec=records.length?makeRec():initial;records.push(rec);return rec;},
    setTimer:(fn,delay)=>{const id=++sequence;timers.set(id,{at:time+delay,fn});return id;},clearTimer:id=>{timers.delete(id as number);},
    speak:(text,complete,failed)=>{spoken=text; done=complete; fail=failed;}, cancelSpeech:()=>{}, ...extra }, s=>states.push(s));
  const result = (text:string, final=true) => (records.at(-1)||initial).onresult?.({resultIndex:0,results:[{isFinal:final,0:{transcript:text}}]});
  const tick = (ms:number) => {
    const end=time+ms;let steps=0;
    while(true){const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;
      assert.ok(steps++<100,'timer loop must stay bounded');time=next[1].at;timers.delete(next[0]);next[1].fn();}
    time=end;
  };
  return {c,heard,states,result,tick,start:(continuous=false)=>c.start(t=>heard.push(t),{continuous}),
    get rec(){return records.at(-1)||initial;},get timerCount(){return timers.size;}, get starts(){return starts;},get stops(){return stops;},get aborts(){return aborts;},get spoken(){return spoken;},done:()=>done(),fail:()=>fail()};
}
test('microphone is opt-in; one Korean result delivers once and stops capture',()=>{
  const f=fixture(); assert.equal(f.starts,0); f.start(); assert.equal(f.rec.lang,'ko-KR'); assert.equal(f.rec.continuous,false);
  f.result('진행 중',false); assert.deepEqual(f.heard,[]); assert.equal(f.states.at(-1)?.interim,'진행 중');
  f.result(' SP1 상태 알려줘 '); f.result('두 번째'); assert.deepEqual(f.heard,['SP1 상태 알려줘']); assert.ok(f.aborts>=1);
});
test('cancel invalidates old callbacks, including permission and TTS callbacks',()=>{
  const f=fixture(); f.start(); const old=f.rec.onresult; f.c.cancel(); old?.({resultIndex:0,results:[{isFinal:true,0:{transcript:'오래된 말'}}]}); assert.deepEqual(f.heard,[]);
  let resumed=0; f.c.speak('답변',()=>resumed++); f.c.cancel(); f.done(); assert.equal(resumed,0); assert.equal(f.states.at(-1)?.phase,'idle');
});
test('denial ends capture and a later final result cannot be submitted',()=>{
  const f=fixture(); f.start(); f.rec.onerror?.({error:'not-allowed'}); f.result('권한 오류 후'); assert.deepEqual(f.heard,[]); assert.equal(f.states.at(-1)?.phase,'error'); assert.match(f.states.at(-1)?.error||'',/권한/);
});
test('empty speech and normal end reconnect without sending an empty turn',()=>{ const f=fixture(); f.start(); f.result(' '); f.rec.onend?.(); assert.deepEqual(f.heard,[]); assert.equal(f.states.at(-1)?.phase,'reconnecting'); f.tick(250); assert.equal(f.starts,2); assert.equal(f.states.at(-1)?.phase,'listening'); f.c.cancel(); });
test('HTTP and unsupported browsers remain text capable without starting recognition',()=>{
  for(const extra of [{secure:false},{recognition:undefined}]) { const f=fixture(extra); f.start(); assert.equal(f.c.canRecognize,false); assert.equal(f.starts,0); assert.equal(f.states.at(-1)?.phase,'error'); }
});
test('constructor, stop and abort failures do not escape UI voice handling',()=>{
  const f=fixture({recognition:()=>{throw Error('no device');}}); assert.doesNotThrow(()=>f.start()); assert.equal(f.states.at(-1)?.phase,'error');
  const g=fixture(); g.rec.abort=()=>{throw Error('already stopped');}; g.rec.stop=()=>{throw Error('ended');}; g.start(); assert.doesNotThrow(()=>g.result('잘 들림')); assert.deepEqual(g.heard,['잘 들림']); assert.doesNotThrow(()=>g.c.finish());
});
test('speech completion cannot resume listening twice or after cancellation',()=>{
  const f=fixture(); let resumed=0; f.c.speak('답변',()=>resumed++); f.done(); assert.equal(resumed,1); f.c.cancel(); f.done(); assert.equal(resumed,1);
});
test('speech engine failures leave text available and report a Korean error',()=>{
  const f=fixture({speak:()=>{throw Error('engine failed');}}); assert.doesNotThrow(()=>f.c.speak('텍스트 답변')); assert.equal(f.states.at(-1)?.phase,'idle'); assert.match(f.states.at(-1)?.error||'',/화면/);
});
test('recognition and composed text are bounded; blank dictation preserves draft',()=>{
  const f=fixture(); f.start(); f.result('가'.repeat(9000)); assert.equal(f.heard[0].length,8000);
  assert.equal(appendDictation('기존 입력','  '),'기존 입력'); assert.equal(appendDictation('기존 입력 ','새 말'),'기존 입력 새 말'); assert.equal(appendDictation('가'.repeat(7999),'새 말').length,8000);
});
test('spoken response omits code and URLs without altering stored answer',()=>{
  const raw='## 결과 **정상** [상세](https://rcc.opl.io.kr)\n```sh\nreboot\n```';
  const spoken=spokenReply(raw); assert.doesNotMatch(spoken,/https|reboot|\*|```/); assert.match(spoken,/코드 내용은 화면/); assert.match(raw,/reboot/); assert.equal(spokenReply('가'.repeat(4000)).length,3000);
});


test('dictation appends successive final results and ignores repeated final indices',()=>{
  const f=fixture();f.start(true);assert.equal(f.rec.continuous,true);
  f.result('첫 문장');
  f.rec.onresult?.({resultIndex:1,results:[{isFinal:true,0:{transcript:'첫 문장'}},{isFinal:true,0:{transcript:'다음 문장'}}]});
  f.rec.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:'첫 문장'}},{isFinal:true,0:{transcript:'다음 문장'}}]});
  assert.deepEqual(f.heard,['첫 문장','다음 문장']);assert.equal(f.aborts,0);assert.equal(f.states.at(-1)?.phase,'listening');f.c.cancel();
});
test('dictation survives browser end and accepts the next recognizer result',()=>{
  const f=fixture();f.start(true);f.result('첫 문장');const old=f.rec;old.onend?.();f.tick(250);f.result('이어 말하기');old.onresult?.({resultIndex:1,results:[{isFinal:true,0:{transcript:'늦은 중복'}}]});
  assert.deepEqual(f.heard,['첫 문장','이어 말하기']);assert.equal(f.starts,2);f.c.cancel();
});
test('no-speech reconnects the enabled input mode without a fatal error',()=>{
  const f=fixture();f.start(true);f.rec.onerror?.({error:'no-speech'});assert.equal(f.states.at(-1)?.phase,'reconnecting');assert.equal(f.states.at(-1)?.error,'');f.tick(250);assert.equal(f.starts,2);f.c.cancel();
});
test('a 60-second session rotation restarts capture instead of ending the input mode',()=>{
  const f=fixture();f.start(true);f.tick(60000);assert.equal(f.stops,1);assert.equal(f.states.at(-1)?.phase,'reconnecting');f.tick(250);assert.equal(f.starts,2);assert.equal(f.states.at(-1)?.phase,'listening');f.c.cancel();
});
test('explicit finish stops continuous input and never schedules another recognizer',()=>{
  const f=fixture();f.start(true);f.result('남길 말');f.c.finish();f.tick(120000);assert.equal(f.starts,1);assert.equal(f.states.at(-1)?.phase,'idle');assert.equal(f.timerCount,0);
});
test('finish accepts the final flushed dictation but ignores results after end',()=>{
  const f=fixture();f.start(true);f.rec.stop=()=>{};f.c.finish();assert.equal(f.states.at(-1)?.phase,'finishing');f.result('마지막 말');f.rec.onend?.();f.result('끝난 뒤 말');assert.deepEqual(f.heard,['마지막 말']);assert.equal(f.states.at(-1)?.phase,'idle');
});
test('finish or cancel during retry prevents a later spontaneous microphone start',()=>{
  for(const action of ['finish','cancel'] as const){const f=fixture();f.start(true);f.rec.onend?.();f.c[action]();f.tick(120000);assert.equal(f.starts,1);assert.equal(f.timerCount,0);}
});
test('permission denial is terminal and never automatically prompts again',()=>{
  for(const error of ['not-allowed','service-not-allowed','audio-capture','language-not-supported']){const f=fixture();f.start(true);f.rec.onerror?.({error});f.tick(120000);assert.equal(f.starts,1);assert.equal(f.states.at(-1)?.phase,'error');assert.equal(f.timerCount,0);}
});
test('network retry is bounded, then the mode stops with a visible error',()=>{
  const f=fixture();f.start(true);f.rec.onerror?.({error:'network'});f.tick(250);f.rec.onerror?.({error:'network'});f.tick(500);f.rec.onerror?.({error:'network'});f.tick(120000);assert.equal(f.starts,3);assert.equal(f.states.at(-1)?.phase,'error');assert.equal(f.timerCount,0);
});
test('duplicate end events never create overlapping retry timers',()=>{
  const f=fixture();f.start(true);const old=f.rec;old.onend?.();old.onend?.();assert.equal(f.timerCount,1);f.tick(250);assert.equal(f.starts,2);old.onend?.();f.tick(100);assert.equal(f.starts,2);f.c.cancel();
});
test('missing browser terminal event is retired before one controlled retry',()=>{
  const f=fixture();f.start(true);const old=f.rec;old.abort=()=>{};old.onerror?.({error:'no-speech'});f.tick(1499);assert.equal(f.starts,1);f.tick(251);assert.equal(f.starts,2);old.onend?.();assert.equal(f.starts,2);f.c.cancel();
});
test('cancelled pending microphone start cannot later report listening',()=>{
  const f=fixture();f.rec.start=()=>{};f.start(true);assert.equal(f.states.at(-1)?.phase,'starting');const old=f.rec;f.c.cancel();old.onstart?.();assert.equal(f.states.at(-1)?.phase,'idle');assert.equal(f.timerCount,0);
});
test('playback errors still complete exactly once to resume a conversation',()=>{
  const f=fixture();let resumed=0;f.c.speak('답변',()=>resumed++);f.fail();f.done();f.fail();assert.equal(resumed,1);assert.equal(f.states.at(-1)?.phase,'idle');assert.match(f.states.at(-1)?.error||'',/읽/);
});
test('empty or unavailable playback does not strand the next listening turn',()=>{
  for(const f of [fixture(),fixture({speak:undefined})]){let resumed=0;f.c.speak('   ',()=>resumed++);assert.equal(resumed,1);}
});
