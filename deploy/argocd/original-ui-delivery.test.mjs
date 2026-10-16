import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';

// Exercise the actual local provenance gate without accessing Kubernetes,
// credentials, Git hosting or the remainder of the publisher.
const source=fs.readFileSync(new URL('./publish-reviewed.py',import.meta.url),'utf8');
const gate=source.slice(source.indexOf('authorization = payload.get'),source.indexOf('validation_script ='));
const baseline={authorization:{sourceMessage:'48039',requester:'7506104055',scope:'RCC complete original Argo CD UI in the RCC shell'},files:[{path:'apps/rcc-web/base/deployment.yaml'},{path:'ARGOCD-ORIGINAL-UI.md'}],conformance:{payloadDigest:'test-only'},policy:{baseline:{}}};
const navigation={...baseline,authorization:{sourceMessage:'48045',requester:'7506104055',scope:'RCC Argo CD summary return navigation'},files:[{path:'apps/rcc-web/base/deployment.yaml'},{path:'ARGOCD-RETURN-NAV.md'}]};
const defaultEntry={...baseline,authorization:{sourceMessage:'48048',requester:'7506104055',scope:'RCC Argo CD summary as default entry'},files:[{path:'apps/rcc-web/base/deployment.yaml'},{path:'ARGOCD-DEFAULT-ENTRY.md'}]};
function run(payload){return spawnSync('python3',['-c','import json,sys\npayload=json.load(sys.stdin)\n'+gate],{input:JSON.stringify(payload),encoding:'utf8'});}
test('the current original-UI request is recognized only for its web image and documentation',()=>{
  assert.equal(run(baseline).status,0);
  assert.equal(run(navigation).status,0);
  assert.equal(run(defaultEntry).status,0);
});
test('the original-UI publication refuses another requester, scope, target or unknown request',()=>{
  for(const change of [{authorization:{...baseline.authorization,requester:'another-user'}},{authorization:{...baseline.authorization,scope:'unrelated'}},{authorization:{...baseline.authorization,sourceMessage:'unknown'}},{files:[{path:'apps/production/database.yaml'}]}])assert.notEqual(run({...baseline,...change}).status,0);
  for(const change of [{authorization:{...navigation.authorization,requester:'another-user'}},{authorization:{...navigation.authorization,scope:'unrelated'}},{files:[{path:'apps/rcc-backend/deployment.yaml'}]},{files:[{path:'ARGOCD-ORIGINAL-UI.md'}]}])assert.notEqual(run({...navigation,...change}).status,0);
  for(const change of [{authorization:{...defaultEntry.authorization,requester:'another-user'}},{authorization:{...defaultEntry.authorization,scope:'unrelated'}},{files:[{path:'apps/rcc-backend/deployment.yaml'}]},{files:[{path:'ARGOCD-RETURN-NAV.md'}]}])assert.notEqual(run({...defaultEntry,...change}).status,0);
});
test('the current request does not bypass content-bound conformance or frozen-baseline requirements',()=>{
  for(const change of [{conformance:{}},{policy:null}])assert.notEqual(run({...baseline,...change}).status,0);
  for(const change of [{conformance:{}},{policy:null}])assert.notEqual(run({...navigation,...change}).status,0);
  for(const change of [{conformance:{}},{policy:null}])assert.notEqual(run({...defaultEntry,...change}).status,0);
});
