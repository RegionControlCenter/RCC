import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { probeResultState, stateFactsScript, compareStateCopyFacts } from './lib/openclaw-state-copy.mjs';
const regular = ['target-platform-image','engine-version','generated-r2d2-config','config-schema','required-methods-and-scopes','isolated-gateway-start','rcc-signed-websocket-protocol','different-user-rejected','primary-model-and-mcp','coding-model-key-and-no-tools'].map(check=>({check,ok:true}));
test('synthetic and restored-state modes require their own complete, unique successful evidence',()=>{
  assert.equal(probeResultState(regular),'technical-probe-passed');
  assert.equal(probeResultState(regular,true),'blocked');
  const restored=[...regular,...['verified-backup-restored','original-sessions-and-transcripts-retained'].map(check=>({check,ok:true}))];
  assert.equal(probeResultState(restored,true),'technical-probe-passed');
  assert.equal(probeResultState(restored),'blocked');
  assert.equal(probeResultState([...restored.slice(0,-1),{check:'verified-backup-restored',ok:true}],true),'blocked');
  assert.equal(probeResultState(restored.map((x,i)=>i===11?{...x,ok:false}:x),true),'blocked');
});

test('real canonical SQLite transcript bodies cannot change behind preserved session and event identities',()=>{
  const root=mkdtempSync(join(tmpdir(),'r2d2-transcript-copy-'));
  const db=new DatabaseSync(join(root,'openclaw-agent.sqlite'));
  const facts=()=>JSON.parse(execFileSync(process.execPath,['-e',stateFactsScript],{env:{...process.env,R2D2_STATE_COPY_ROOT:root},encoding:'utf8'}));
  try{
    db.exec('CREATE TABLE transcript_events(session_id TEXT, seq INTEGER, event_json TEXT, event_zstd BLOB, PRIMARY KEY(session_id,seq))');
    const insert=db.prepare('INSERT INTO transcript_events VALUES(?,?,?,?)');
    insert.run('owned-session',1,'{"text":"original response"}',null);
    insert.run('owned-session',2,null,Buffer.from([1,2,3]));
    const before=facts();
    assert.equal(before.databases[0].tables[0].rowHashes.length,2);
    assert.equal(compareStateCopyFacts(before,facts()).ok,true);
    insert.run('new-session',1,'{"text":"new candidate output"}',null);
    assert.equal(compareStateCopyFacts(before,facts()).ok,true);
    db.exec("UPDATE transcript_events SET event_json='changed response' WHERE seq=1 AND session_id='owned-session'");
    const changed=facts();
    assert.deepEqual(changed.databases[0].tables[0].ids.slice(0,2),before.databases[0].tables[0].ids);
    assert.equal(compareStateCopyFacts(before,changed).ok,false);
    db.prepare('UPDATE transcript_events SET event_json=? WHERE seq=1 AND session_id=?').run('{"text":"original response"}','owned-session');
    db.prepare('UPDATE transcript_events SET event_zstd=? WHERE seq=2').run(Buffer.from([9,8,7]));
    assert.equal(compareStateCopyFacts(before,facts()).ok,false);
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});

test('retention refuses old or incomplete transcript payload evidence',()=>{
  const database={file:'agent.sqlite',tables:[{name:'transcript_events',count:1,hashPayload:true,ids:['same-id'],rowHashes:[]}]};
  assert.equal(compareStateCopyFacts({databases:[database]},{databases:[database]}).ok,false);
  assert.equal(compareStateCopyFacts({payloadHashVersion:1,databases:[database]},{payloadHashVersion:1,databases:[database]}).ok,false);
});
