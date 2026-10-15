import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const module=fileURLToPath(new URL('./configure-original-view.py',import.meta.url));
const policy=readFileSync(new URL('./cc1/rcc-original-view-policy.txt',import.meta.url),'utf8');
test('original screen access adds only GET rules, with application scope limited to existing projects',()=>{
 for(const line of policy.trim().split('\n')){const [type,role,resource,action,scope,effect]=line.split(',').map(p=>p.trim());
  assert.equal(type,'p');assert.equal(role,'role:rcc-native-view');assert.equal(action,'get');assert.equal(effect,'allow');
  assert.ok(!['exec','logs','extensions'].includes(resource));
  if(['applications','applicationsets'].includes(resource))assert.ok(['rcc-platform/*','rcc-openclaw-updates/*'].includes(scope));
 }
});
test('the merge preserves every existing policy byte and all other config fields; repeats make no patch',()=>{
 const source=`import importlib.util,json,copy
s=importlib.util.spec_from_file_location('view_policy',${JSON.stringify(module)});m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
old='p, role:operator, applications, sync, existing/*, allow\\n\\n'
c={'metadata':{'name':'argocd-rbac-cm','namespace':'argocd','uid':'uid-1','resourceVersion':'19'},'data':{'policy.default':'role:rcc-none','policy.matchMode':'glob','policy.csv':old,'policy.other.csv':'unchanged'},'binaryData':{'keep':'value'}}
before=copy.deepcopy(c);added,ops=m.plan(c)
assert c==before
assert [p['op'] for p in ops]==['test','test','test','replace']
assert all(p['path'] in ['/metadata/uid','/metadata/resourceVersion','/data/policy.csv'] for p in ops)
merged=ops[-1]['value'];assert merged.startswith(old)
c['data']['policy.csv']=merged
again,_=m.plan(c);assert not again
for field in ['policy.default','policy.matchMode','policy.other.csv']:assert c['data'][field]==before['data'][field]
print(json.dumps({'added':len(added),'idempotent':True,'preserved':True}))
`;
 const result=JSON.parse(execFileSync('python3',['-c',source],{encoding:'utf8'}));assert.equal(result.preserved,true);assert.equal(result.idempotent,true);assert.ok(result.added>0);
});
test('policy merges reject changed identity, implicit permissions and incompatible match mode',()=>{
 const source=`import importlib.util,copy
s=importlib.util.spec_from_file_location('view_policy',${JSON.stringify(module)});m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
c={'metadata':{'name':'argocd-rbac-cm','namespace':'argocd','uid':'a','resourceVersion':'1'},'data':{'policy.default':'role:rcc-none','policy.matchMode':'glob','policy.csv':''}}
for section,key,value in [('metadata','name','other'),('metadata','namespace','other'),('data','policy.default','role:admin'),('data','policy.matchMode','regex')]:
 x=copy.deepcopy(c);x[section][key]=value
 try:m.plan(x)
 except RuntimeError:pass
 else:raise AssertionError('unsafe merge accepted')
print('verified')
`;
 assert.equal(execFileSync('python3',['-c',source],{encoding:'utf8'}).trim(),'verified');
});
