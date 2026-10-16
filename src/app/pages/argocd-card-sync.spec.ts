import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationSyncState } from './argocd-native-model.ts';
import type { ArgoApplication } from './argocd-native-model.ts';
const ready: ArgoApplication = {name:'rcc-cc1-web',label:'중앙 웹',available:true,state:'Healthy',uid:'observed-uid',generation:2,sourceBound:true,syncEnabled:true,managedBy:'reviewed-git-delivery'};
test('a bound reviewed target can open confirmation even when its declaration is already synced',()=>{
  assert.equal(applicationSyncState({...ready,sync:'Synced'}).kind,'ready');
  assert.equal(applicationSyncState({...ready,sync:'OutOfSync'}).kind,'ready');
});
test('agent release ownership cannot be turned into generic sync by an inconsistent capability flag',()=>{
  for(const name of ['rcc-cc1-openclaw-system','rcc-cc1-openclaw-personal']) {
    const state=applicationSyncState({...ready,name,managedBy:'agent-release-control',syncEnabled:true});
    assert.equal(state.kind,'release');assert.ok(state.reason.includes('릴리스'));
  }
});
test('unavailable observations never authorize a write from retained capability or release metadata',()=>{
  for(const managedBy of ['reviewed-git-delivery','agent-release-control']) {
    const state=applicationSyncState({...ready,managedBy,available:false});assert.equal(state.kind,'blocked');assert.ok(state.reason.includes('조회'));
  }
});
test('pending or terminating operations block another dispatch even if one pending flag is missing',()=>{
  assert.equal(applicationSyncState({...ready,pendingOperation:true}).kind,'blocked');
  for(const phase of ['Running','Terminating']) assert.equal(applicationSyncState({...ready,operation:{phase,revision:null,startedAt:null,finishedAt:null,message:''}}).kind,'blocked');
});
test('missing target identity, nonintegral generation and source mismatch are explicit blocking states',()=>{
  for(const changes of [{uid:undefined},{generation:0},{generation:1.2},{sourceBound:false},{syncEnabled:false}]) assert.equal(applicationSyncState({...ready,...changes}).kind,'blocked');
});
