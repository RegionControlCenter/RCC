import test from 'node:test';
import assert from 'node:assert/strict';
import { resourceGraph, NODE_WIDTH, NODE_HEIGHT } from './argocd-resource-graph.ts';
import type { ArgoApplication, ArgoNode } from './argocd-native-model.ts';
const app: ArgoApplication = {name:'web',label:'웹',available:true,state:'Healthy',health:'Healthy'};
const node = (uid: string,kind: string,parents: string[] = []): ArgoNode => ({uid,kind,name:uid,namespace:'polyon-rcc',group:'apps',parents,health:'Healthy',createdAt:null,message:'',info:[]});
const empty = {query:'',kind:'',health:''};
const nodes = [node('svc','Service'),node('deploy','Deployment'),node('rs-a','ReplicaSet',['deploy']),node('rs-b','ReplicaSet',['deploy']),node('pod-a','Pod',['rs-a'])];
test('application, service, deployment, replica and pod occupy distinct levels without overlap and use real ownership edges',()=>{
 const g=resourceGraph(app,nodes,empty,new Set());const by=new Map(g.nodes.map(i=>[i.node.uid,i]));
 assert.equal(g.nodes.length,6);assert.equal(g.edges.filter(e=>e.managed).length,2);
 for(const [parent,child] of [['deploy','rs-a'],['rs-a','pod-a'],['deploy','rs-b']]) {assert.ok(by.get(child)!.x > by.get(parent)!.x);assert.ok(g.edges.some(e=>e.from===parent&&e.to===child&&!e.managed));}
 for(const a of g.nodes)for(const b of g.nodes)if(a!==b&&a.x===b.x)assert.ok(Math.abs(a.y-b.y)>=NODE_HEIGHT);
 assert.ok(g.width>=Math.max(...g.nodes.map(n=>n.x))+NODE_WIDTH);assert.ok(g.height>=Math.max(...g.nodes.map(n=>n.y))+NODE_HEIGHT);
});
test('filter keeps ancestors as context but counts only actual matches',()=>{
 const g=resourceGraph(app,nodes,{...empty,query:'pod-a'},new Set());assert.equal(g.matches,1);assert.deepEqual(g.nodes.map(n=>n.node.uid).sort(),['application:web','deploy','pod-a','rs-a']);assert.equal(g.nodes.find(n=>n.node.uid==='deploy')!.context,true);
});
test('collapse hides descendants without reintroducing them as orphan roots; expand restores them',()=>{
 const g=resourceGraph(app,nodes,empty,new Set(['deploy']));assert.deepEqual(g.nodes.map(n=>n.node.uid).sort(),['application:web','deploy','svc']);assert.equal(resourceGraph(app,nodes,empty,new Set()).nodes.length,6);
});
test('shared children, cycles and missing parents are finite and never duplicate a node',()=>{
 const input=[node('a','Deployment',['b']),node('b','ReplicaSet',['a']),node('orphan','Pod',['missing']),node('shared','Pod',['a','orphan'])];
 const g=resourceGraph(app,input,empty,new Set());assert.equal(g.nodes.length,5);assert.equal(new Set(g.nodes.map(n=>n.node.uid)).size,5);assert.ok(g.nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
});
test('layout is stable under input reordering and never changes source observations',()=>{
 const before=structuredClone(nodes),a=resourceGraph(app,nodes,empty,new Set()),b=resourceGraph(app,[...nodes].reverse(),empty,new Set());assert.deepEqual(a,b);assert.deepEqual(nodes,before);
});
test('empty results retain the application root and never fabricate healthy resource children',()=>{
 const g=resourceGraph(app,nodes,{...empty,health:'Degraded'},new Set());assert.equal(g.nodes.length,1);assert.equal(g.matches,0);assert.equal(g.edges.length,0);
});

test('fully wrapped labels expand row spacing, canvas bounds and owner edge centres together',()=>{
 const g=resourceGraph(app,nodes,empty,new Set(),228);
 assert.ok(g.nodes.every(n=>n.height===228));
 for(const a of g.nodes)for(const b of g.nodes)if(a!==b&&a.x===b.x)assert.ok(Math.abs(a.y-b.y)>=228+30);
 for(const edge of g.edges){const a=g.nodes.find(n=>n.node.uid===edge.from)!,b=g.nodes.find(n=>n.node.uid===edge.to)!;assert.ok(edge.path.startsWith(`M ${a.x+NODE_WIDTH} ${a.y+a.height/2} `));assert.ok(edge.path.endsWith(` V ${b.y+b.height/2} H ${b.x}`));}
 assert.ok(g.height>=Math.max(...g.nodes.map(n=>n.y+n.height))+24);
});
