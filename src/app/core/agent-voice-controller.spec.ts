import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentVoiceController, appendDictation, spokenReply, type RecognitionLike, type VoiceState } from './agent-voice-controller.ts';

function fixture(extra = {}) {
  const heard: string[] = [], states: VoiceState[] = [];
  let starts = 0, stops = 0, aborts = 0, spoken = '', done = () => {}, fail = () => {};
  const rec: RecognitionLike = { lang:'', interimResults:false, continuous:true, maxAlternatives:0,
    onresult:null, onerror:null, onend:null, start(){starts++;}, stop(){stops++;}, abort(){aborts++;} };
  const c = new AgentVoiceController({ secure:true, recognition:()=>rec,
    speak:(text,complete,failed)=>{spoken=text; done=complete; fail=failed;}, cancelSpeech:()=>{}, ...extra }, s=>states.push(s));
  const result = (text:string, final=true) => rec.onresult?.({resultIndex:0,results:[{isFinal:final,0:{transcript:text}}]});
  return {c,rec,heard,states,result,start:()=>c.start(t=>heard.push(t)), get starts(){return starts;},get stops(){return stops;},get aborts(){return aborts;},get spoken(){return spoken;},done:()=>done(),fail:()=>fail()};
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
test('empty speech and normal end do not send an empty user turn',()=>{ const f=fixture(); f.start(); f.result(' '); f.rec.onend?.(); assert.deepEqual(f.heard,[]); assert.equal(f.states.at(-1)?.phase,'idle'); });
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
  const f=fixture({speak:()=>{throw Error('engine failed');}}); assert.doesNotThrow(()=>f.c.speak('텍스트 답변')); assert.equal(f.states.at(-1)?.phase,'error'); assert.match(f.states.at(-1)?.error||'',/화면/);
});
test('recognition and composed text are bounded; blank dictation preserves draft',()=>{
  const f=fixture(); f.start(); f.result('가'.repeat(9000)); assert.equal(f.heard[0].length,8000);
  assert.equal(appendDictation('기존 입력','  '),'기존 입력'); assert.equal(appendDictation('기존 입력 ','새 말'),'기존 입력 새 말'); assert.equal(appendDictation('가'.repeat(7999),'새 말').length,8000);
});
test('spoken response omits code and URLs without altering stored answer',()=>{
  const raw='## 결과 **정상** [상세](https://rcc.opl.io.kr)\n```sh\nreboot\n```';
  const spoken=spokenReply(raw); assert.doesNotMatch(spoken,/https|reboot|\*|```/); assert.match(spoken,/코드 내용은 화면/); assert.match(raw,/reboot/); assert.equal(spokenReply('가'.repeat(4000)).length,3000);
});
