import test from 'node:test';
import assert from 'node:assert/strict';
import { ARGO_SETTING_SECTIONS, settingItems, argoTheme, mergeArgoTheme } from './argocd-settings-model.ts';

test('seven original settings areas have stable independent native identifiers',()=>{
  assert.deepEqual(ARGO_SETTING_SECTIONS.map(x=>x.id),['repos','certs','gpgkeys','clusters','projects','accounts','appearance']);
});
test('one repository URL in two projects keeps distinct detail identities',()=>{
  const rows=settingItems('repos',{items:[{repo:'https://git.example/repo',project:'a'},{repo:'https://git.example/repo',project:'b'}]});
  assert.notEqual(rows[0].id,rows[1].id);assert.equal(rows[0].subtitle,rows[1].subtitle);
});
test('repository credential templates are independent of repository identities',()=>{
  assert.notEqual(settingItems('repos',{items:[{repo:'https://git.example'}]})[0].id,settingItems('repos',{items:[{url:'https://git.example'}]},true)[0].id);
});
test('display projection excludes every upstream authentication object and unknown secret',()=>{
  for(const section of ['repos','clusters','accounts','projects'] as const){
    const rows=settingItems(section,{items:[{name:'one',repo:'https://example',server:'https://cluster',metadata:{name:'one'},spec:{sourceRepos:['*'],jwtTokens:[{token:'private-canary'}]},password:'private-canary',bearerToken:'private-canary',config:{tlsClientConfig:{keyData:'private-canary'}},tokens:[{token:'private-canary'}],credentials:{token:'private-canary'}}]});
    assert.doesNotMatch(JSON.stringify(rows),/private-canary/);
  }
});
test('cluster URLs remain full identifiers including opaque path characters',()=>{
  const url='https://cluster.example:6443/path?a=one#two';const row=settingItems('clusters',{items:[{name:'target',server:url}]})[0];assert.equal(row.id,url);assert.equal(row.subtitle,url);
});
test('inline URL credentials and authentication text cannot enter displayed names or history identifiers',()=>{
  const row=settingItems('repos',{items:[{repo:'https://user:private-canary@example/repo?token=private-query',connectionState:{message:'Bearer private-bearer'}}]})[0];
  const value=JSON.stringify(row);assert.doesNotMatch(value,/private-canary|private-query|private-bearer/);assert.match(value,/example\/repo/);
});
test('connection failure cannot be projected as a healthy registration',()=>{
  assert.equal(settingItems('repos',{items:[{repo:'https://repo',connectionState:{status:'Failed',message:'denied'}}]})[0].status,'Failed');
  assert.equal(settingItems('clusters',{items:[{server:'https://cluster'}]})[0].status,'—');
});
test('project roles preserve actual groups and policies without exporting token material',()=>{
  const rows=settingItems('projects',{items:[{metadata:{name:'p'},spec:{roles:[{name:'view',groups:['readers'],policies:['p, proj:p:view, applications, get, p/*, allow'],jwtTokens:[{token:'must-not-render'}]}]}}]});
  const json=JSON.stringify(rows);assert.match(json,/readers/);assert.match(json,/applications, get/);assert.doesNotMatch(json,/must-not-render|jwtTokens/);
});
test('project synchronization schedule includes actual application namespace and timezone constraints',()=>{
  const item=settingItems('projects',{items:[{metadata:{name:'p'},spec:{syncWindows:[{kind:'deny',schedule:'0 9 * * *',duration:'1h',timeZone:'Asia/Seoul',applications:['app-a'],namespaces:['ns-a'],manualSync:false}]}}]})[0];
  const json=JSON.stringify(item);for(const x of ['app-a','ns-a','Asia/Seoul','0 9 * * *'])assert.ok(json.includes(x));
});
test('project kind restrictions and destinations are preserved separately',()=>{
  const item=settingItems('projects',{items:[{metadata:{name:'p'},spec:{destinations:[{server:'https://cluster',namespace:'ns'}],clusterResourceWhitelist:[{group:'apps',kind:'Deployment'}],namespaceResourceBlacklist:[{group:'',kind:'Secret'}]}}]})[0];
  const json=JSON.stringify(item);for(const x of ['https://cluster','Deployment','Secret','ns'])assert.ok(json.includes(x));
});
test('account active and disabled states remain separate from unknown',()=>{
  assert.deepEqual(settingItems('accounts',{items:[{name:'on',enabled:true},{name:'off',enabled:false},{name:'unknown'}]}).map(x=>x.status),['활성','비활성','확인 안 됨']);
});
test('public certificates retain distinct algorithms and complete identity fields',()=>{
  const rows=settingItems('certs',{items:[{serverName:'host',certType:'ssh',certSubType:'rsa',certInfo:'fingerprint-one'},{serverName:'host',certType:'ssh',certSubType:'ed25519',certInfo:'fingerprint-two'}]});assert.notEqual(rows[0].id,rows[1].id);assert.match(JSON.stringify(rows),/fingerprint-two/);
});
test('public GnuPG fingerprints are displayed without unrelated trust records',()=>{
  const row=settingItems('gpgkeys',{items:[{keyID:'ABC',fingerprint:'0123456789',owner:'owner',privateKey:'secret-canary'}]})[0];assert.equal(row.id,'ABC');assert.match(JSON.stringify(row),/0123456789/);assert.doesNotMatch(JSON.stringify(row),/secret-canary/);
});
test('empty observed lists remain empty instead of synthetic examples',()=>{
  for(const s of ARGO_SETTING_SECTIONS)assert.deepEqual(settingItems(s.id,{items:[]}),[]);
});
test('upstream values remain text for the template and never become trusted markup',()=>{
  const name='<img src=x onerror=alert(1)>';assert.equal(settingItems('accounts',{items:[{name}]})[0].name,name);
});
test('long resource names are never shortened by the display contract',()=>{
  const name='full-'.repeat(70);assert.equal(settingItems('projects',{items:[{metadata:{name},spec:{}}]})[0].name,name);
});
test('existing original preferences supply the same theme semantics including old versions',()=>{
  assert.equal(argoTheme(null),'auto');assert.equal(argoTheme('{"version":5,"theme":"dark"}'),'dark');assert.equal(argoTheme('{"version":1,"theme":"dark"}'),'auto');assert.equal(argoTheme('{broken'),'auto');
});
test('theme edits preserve all other original view state and future versions',()=>{
  const prior={version:9,theme:'light',hideSidebar:true,appDetails:{zoom:1.25,view:'tree'},appList:{favoritesAppList:['existing-app']},unknown:{keep:true}};
  assert.deepEqual(JSON.parse(mergeArgoTheme(JSON.stringify(prior),'dark')),{...prior,theme:'dark'});
});
test('new browser theme uses the original preference version and native storage format',()=>{
  assert.deepEqual(JSON.parse(mergeArgoTheme(null,'light')),{version:5,theme:'light'});
});
test('corrupt non-object preferences cannot be silently overwritten',()=>{
  for(const value of ['{broken','[]','null','"text"'])assert.throws(()=>mergeArgoTheme(value,'dark'));
});
test('unsupported themes are rejected rather than persisted as successful changes',()=>{
  assert.throws(()=>mergeArgoTheme('{}','unsupported' as 'auto'));
});
