'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createFleetStatus, extendCentralStatus } = require('./agent-fleet-status');
const { createRegistry } = require('../kubernetes-clusters/client');
const now = Date.parse('2026-10-15T02:00:00Z');
const uid = n => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const pod = (name, phase='Running', ready=true) => ({metadata:{name,namespace:'default'},spec:{containers:[{name:'app'}]},status:{phase,conditions:[{type:'Ready',status:ready?'True':'False'}],containerStatuses:[{ready,restartCount:1}]}});
function harness({ bad, partial, metricItems, size=3 } = {}) {
  const calls=[];
  const clusters=Array.from({length:size},(_,i)=>({id:['cc1','sp1','cc2'][i] || 'remote'+i, uid:uid(i+1), apiServer:'https://configured.invalid', caFile:'/protected/ca', reader:{tokenFile:'/protected/reader'}, writeNamespaces:['polyon-rcc-change'], executionInstalled:true}));
  const request=async(p,method,path)=>{
    calls.push({id:p.id,method,path});
    if(p.id===bad) throw {code:502,msg:'private backend details must not be disclosed'};
    let value;
    if(path==='/api/v1/namespaces/kube-system') value={metadata:{uid:p.uid}};
    else if(path.startsWith('/api/v1/nodes?')) value={metadata:partial?{continue:'opaque'}:{},items:[{metadata:{name:p.id+'-node',uid:uid(10)},status:{nodeInfo:{kubeletVersion:'v1.37.1+k3s1',osImage:'Ubuntu',architecture:'arm64'},allocatable:{cpu:'4',memory:'24Gi'},conditions:[{type:'Ready',status:'True'}]}}]};
    else if(path.startsWith('/api/v1/pods?')) value={metadata:{},items:[pod('ok'),pod('not-ready','Running',false),pod('done','Succeeded'),{...pod('hidden'),metadata:{namespace:'polyon-rcc-agent',name:'hidden'}}]};
    else if(path==='/apis/metrics.k8s.io/v1beta1/nodes') value={items:metricItems || [{metadata:{name:p.id+'-node'},timestamp:new Date(now-5000).toISOString(),window:'30s',usage:{cpu:'250000000n',memory:'1Gi'}}]};
    else throw Error('unexpected route');
    return new Response(JSON.stringify(value),{status:200});
  };
  const registry=createRegistry({document:{version:1,controlCenterId:'cc1',clusters},request});
  return {api:createFleetStatus({registry,now:()=>now}),registry,calls};
}
const data = async(api,args) => JSON.parse((await api.run(args)).text);
test('fleet reads each registered identity without local fallback; Ready is not Running and completed jobs are separate',async()=>{
  const h=harness(),r=await data(h.api);
  assert.equal(r.items.length,3);assert.equal(r.truncated,false);
  assert.deepEqual(r.items.map(x=>x.clusterId),['cc1','sp1','cc2']);
  for(const x of r.items){assert.equal(x.pods.active,2);assert.equal(x.pods.ready,1);assert.equal(x.pods.completed,1);assert.equal(x.metrics.coverage,1);assert.equal(x.nodes.items[0].current.cpuCores,.25);assert.equal(x.nodes.items[0].current.memoryBytes,1024**3);assert.equal(x.nodes.items[0].allocatable.memoryBytes,24*1024**3);}
  assert.ok(h.calls.every(c=>c.method==='GET'));assert.ok(h.calls.every(c=>!c.path.includes('/secrets')));
});
test('one target outage remains unavailable without replacing its data or losing other targets',async()=>{
  const h=harness({bad:'sp1'}),r=await data(h.api);
  const sp=r.items.find(x=>x.clusterId==='sp1');assert.equal(sp.state,'unavailable');assert.equal(sp.nodes,null);assert.equal(r.items[2].nodes.ready,1);
  assert.ok(!JSON.stringify(r).includes('private backend details'));
  assert.equal(h.calls.filter(c=>c.id==='sp1').length,1);
});
test('unknown selected cluster is rejected before any request and explicit selection touches only that target',async()=>{
  const h=harness();await assert.rejects(h.api.run({clusterId:''}),e=>e.code===400);await assert.rejects(h.api.run({clusterId:'missing'}),e=>e.code===404);assert.equal(h.calls.length,0);
  const r=await data(h.api,{clusterId:'sp1'});assert.equal(r.items.length,1);assert.equal(r.items[0].clusterId,'sp1');assert.ok(h.calls.every(c=>c.id==='sp1'));
});
test('stale future duplicate or unmatched metric values are missing, never zero',async()=>{
  for(const metricItems of [
    [{metadata:{name:'sp1-node'},timestamp:new Date(now-200000).toISOString(),window:'30s',usage:{cpu:'1',memory:'1Gi'}}],
    [{metadata:{name:'sp1-node'},timestamp:new Date(now+31000).toISOString(),window:'30s',usage:{cpu:'1',memory:'1Gi'}}],
    [{metadata:{name:'other-node'},timestamp:new Date(now).toISOString(),window:'30s',usage:{cpu:'1',memory:'1Gi'}}],
    Array(2).fill({metadata:{name:'sp1-node'},timestamp:new Date(now).toISOString(),window:'30s',usage:{cpu:'1',memory:'1Gi'}}),
  ]){const h=harness({metricItems}),r=await data(h.api,{clusterId:'sp1'});assert.equal(r.items[0].nodes.items[0].current,null);assert.equal(r.items[0].metrics.coverage,0);}
});
test('partial resource pages are explicit and fleet size is bounded',async()=>{
  const a=await data(harness({partial:true}).api);assert.ok(a.items.every(x=>x.state==='partial'&&x.nodes.truncated));
  const h=harness({size:21}),b=await data(h.api);assert.equal(b.queried,20);assert.equal(b.truncated,true);assert.equal(b.registered,21);assert.equal(new Set(h.calls.map(c=>c.id)).size,20);
});
test('cluster identity drift discards target data and never releases a confirmed health value',async()=>{
  let calls=0;const p={id:'sp1',clusterUid:uid(1),displayName:'SP1'};
  const registry={configured:true,controlCenterId:'cc1',publicProfiles:()=>[p],identity:async()=>({clusterId:'sp1',clusterUid:++calls===1?uid(1):uid(2)}),json:async()=>({items:[]})};
  const r=await data(createFleetStatus({registry,now:()=>now}));assert.equal(r.items[0].state,'unavailable');assert.equal(r.items[0].nodes,null);assert.equal(r.items[0].error.code,409);
});
test('effective capabilities require actual tools and executor; host access remains separately authorised',()=>{
  const h=harness(),value={tools:{effective:[{id:'fleet_status'},{id:'host_status'}]},changes:{ingress:{namespaces:['polyon-rcc','polyon-rcc-change'],createUpdate:true,delete:true}}};
  const s=extendCentralStatus(value,{registry:h.registry,workload:{status:{readyReplicas:1}},origin:'https://rcc.opl.io.kr'});
  assert.deepEqual(s.managedClusters[1].capabilities.deployment,[]);assert.equal(s.changes.deployment.canPropose,false);assert.equal(s.central.hostReadRequiresExistingAssignment,true);
  assert.deepEqual(s.changes.ingress.namespaces,['polyon-rcc-change']);assert.deepEqual(s.changes.ingress.legacyUnqualifiedNamespaces,['polyon-rcc','polyon-rcc-change']);
  const enabled=structuredClone(value);enabled.tools.effective.push({id:'propose_change'},{id:'deployment_restart_plan'});
  const ready=extendCentralStatus(enabled,{registry:h.registry,workload:{status:{readyReplicas:1},spec:{template:{metadata:{annotations:{'rcc.polyon.io/workload-contract':'reviewed-deployment-mutations/v1'}}}}}});
  assert.deepEqual(ready.managedClusters[1].capabilities.deployment,['restart','scale','set-image']);
});

test('routed restart capability is represented without advertising scale/image without effective tools',()=>{
 const h=harness(),value={tools:{effective:[{id:'route_evaluate'},{id:'route_dispatch'}]},changes:{ingress:{createUpdate:false,delete:false}}};
 const s=extendCentralStatus(value,{registry:h.registry,workload:{status:{readyReplicas:1},spec:{template:{metadata:{annotations:{'rcc.polyon.io/workload-contract':'reviewed-deployment-mutations/v1'}}}}}});
 assert.deepEqual(s.managedClusters[1].capabilities.deployment,['restart']);assert.equal(s.changes.deployment.canPropose,true);
});
