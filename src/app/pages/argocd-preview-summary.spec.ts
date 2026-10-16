import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationPreviewSummary } from './argocd-native-model.ts';
import type { ArgoApplication } from './argocd-native-model.ts';
const good: ArgoApplication = {name:'web',label:'중앙 웹',available:true,state:'Healthy',health:'Healthy',sync:'Synced',freshness:'Fresh',deployedRevision:'a'.repeat(40),
  operation:{phase:'Succeeded',revision:'a'.repeat(40),startedAt:null,finishedAt:'2026-10-17T00:00:00Z',message:''},
  history:[{id:1,revision:'a'.repeat(40),deployedAt:'2026-10-16T22:00:00Z',startedAt:null,actor:'검토된 배포'}]};
test('healthy summary shows the last completed deployment without altering source observations',()=>{
  const before=JSON.stringify(good),value=applicationPreviewSummary(good);
  assert.equal(value.health,'Healthy');assert.equal(value.sync,'Synced');assert.equal(value.operation,'Succeeded');assert.equal(value.current,true);assert.deepEqual(value.issues,[]);
  assert.equal(value.deployedRevision,'a'.repeat(40));assert.equal(value.deployedAt,'2026-10-16T22:00:00Z');assert.equal(JSON.stringify(good),before);
});
test('unavailable reads never recycle old green states as current evidence',()=>{
  const value=applicationPreviewSummary({...good,available:false,detail:'조회 연결 실패'});
  assert.equal(value.current,false);assert.equal(value.health,'Unknown');assert.equal(value.sync,'Unknown');assert.equal(value.operation,'Unknown');assert.equal(value.issues[0].tone,'danger');
});
test('stale drift and a pending operation are issues even when the last operation succeeded',()=>{
  const value=applicationPreviewSummary({...good,freshness:'Stale',health:'Degraded',sync:'OutOfSync',pendingOperation:true});
  assert.equal(value.current,false);assert.equal(value.operation,'Running');assert.ok(value.issues.some(i=>i.message.includes('오래')));assert.ok(value.issues.some(i=>i.message.includes('일치하지')));assert.ok(value.issues.some(i=>i.message.includes('진행 중')));
});
test('a failed attempt never becomes the latest applied deployment or an invented success time',()=>{
  const failed={...good,operation:{...good.operation!,phase:'Failed',revision:'b'.repeat(40),finishedAt:'2026-10-17T01:00:00Z',message:'배포 적용 실패'}};
  const value=applicationPreviewSummary(failed);assert.equal(value.deployedRevision,'a'.repeat(40));assert.equal(value.deployedAt,'2026-10-16T22:00:00Z');assert.ok(value.issues.some(i=>i.tone==='danger'&&i.message==='배포 적용 실패'));
  const absent=applicationPreviewSummary({...failed,history:[],deployedRevision:null});assert.equal(absent.deployedRevision,null);assert.equal(absent.deployedAt,null);
});
test('missing deployment evidence stays empty and duplicate conditions remain one readable issue',()=>{
  const absent=applicationPreviewSummary({...good,history:[],deployedRevision:null,operation:{...good.operation!,phase:'NotRun',revision:null,finishedAt:null}});assert.equal(absent.deployedRevision,null);assert.equal(absent.deployedAt,null);
  const condition={type:'ComparisonError',message:'저장소 조회 실패'},value=applicationPreviewSummary({...good,conditions:[condition,condition]});assert.deepEqual(value.issues,[{tone:'danger',message:'ComparisonError · 저장소 조회 실패'}]);
});
