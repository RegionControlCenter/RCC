import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationFacetCounts, applicationFacetValue, applicationFilterQuery, applicationLabelOptions, emptyApplicationFilters, filterApplicationCatalog, readApplicationFilters } from './argocd-native-model.ts';
import type { ArgoApplication } from './argocd-native-model.ts';
import { argoFavoritesKey, readArgoFavorites, writeArgoFavorites } from './argocd-favorites.ts';
const operation = (phase: string) => ({phase,revision:null,startedAt:null,finishedAt:null,message:''});
const good: ArgoApplication = {name:'web',label:'중앙 웹',available:true,state:'Healthy',sync:'Synced',health:'Healthy',freshness:'Fresh',project:'platform',operation:operation('Succeeded'),labels:{team:'platform',region:'cc1'}};
const apps: ArgoApplication[] = [good,
  {...good,name:'pilot',sync:'OutOfSync',health:'Degraded',state:'Degraded',operation:operation('Failed'),labels:{team:'platform',region:'cc2'}},
  {...good,name:'agent',project:'agents',health:'Progressing',operation:operation('Running'),labels:{team:'agents',region:'cc1'}},
  {...good,name:'unavailable',available:false,labels:{}},
];
const names = (values: ArgoApplication[]) => values.map(a=>a.name);
test('OR within a group, AND across groups with existing search/project',()=>{
  const f=emptyApplicationFilters();f.health=['Healthy','Degraded'];f.sync=['Synced','OutOfSync'];f.project='platform';
  assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['web','pilot']);
  f.operation=['Failed'];assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['pilot']);
  f.search='중앙';assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['pilot']);
  f.project='agents';assert.deepEqual(filterApplicationCatalog(apps,f,[]),[]);
});
test('counts exclude their own group but respect other groups and favorites',()=>{
  const f=emptyApplicationFilters();f.health=['Healthy'];f.sync=['OutOfSync'];
  assert.equal(filterApplicationCatalog(apps,f,[]).length,0);
  assert.equal(applicationFacetCounts(apps,f,[],'health')['Degraded'],1);
  assert.equal(applicationFacetCounts(apps,f,[],'sync')['Synced'],1);
  f.favoritesOnly=true;assert.equal(applicationFacetCounts(apps,f,['pilot'],'sync')['Synced'],0);
  assert.equal(applicationFacetCounts(apps,f,['pilot'],'health')['Degraded'],1);
});
test('unavailable is unknown and pending operations override historic success',()=>{
  for(const facet of ['health','sync','operation'] as const)assert.equal(applicationFacetValue(apps[3],facet),'Unknown');
  assert.equal(applicationFacetValue({...good,pendingOperation:true},'operation'),'Running');
  assert.equal(applicationFacetValue({...good,operation:operation('Terminating')},'operation'),'Running');
  assert.equal(applicationFacetValue({...good,operation:undefined},'operation'),'Unknown');
  assert.equal(applicationFacetValue({...good,operation:operation('NotRun')},'operation'),'NotRun');
  const f=emptyApplicationFilters();f.health=['Unknown'];assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['unavailable']);
});
test('favorites and attention compose without changing source order/identity',()=>{
  const original=JSON.stringify(apps),f=emptyApplicationFilters();f.favoritesOnly=true;f.attentionOnly=true;
  assert.deepEqual(names(filterApplicationCatalog(apps,f,['web','pilot'])),['pilot']);
  assert.deepEqual(filterApplicationCatalog(apps,f,[]),[]);assert.equal(JSON.stringify(apps),original);
});
test('labels OR for a common key, distinct keys AND, missing selections remain removable',()=>{
  const f=emptyApplicationFilters();f.labels=['team=platform','team=agents','region=cc1'];
  assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['web','agent']);
  f.labels=['team=platform','region=cc2'];assert.deepEqual(names(filterApplicationCatalog(apps,f,[])),['pilot']);
  f.labels=['removed=value'];assert.equal(filterApplicationCatalog(apps,f,[]).length,0);
  assert.ok(applicationLabelOptions(apps,f,[]).some(o=>o.value==='removed=value' && o.count===0));
  f.project='platform';assert.equal(applicationLabelOptions(apps,f,[]).find(o=>o.value==='team=platform')?.count,2);
});
test('label matching requires own properties and preserves empty values',()=>{
  const f=emptyApplicationFilters();f.labels=['toString=x'];assert.equal(filterApplicationCatalog([good],f,[]).length,0);
  f.labels=['empty='];assert.equal(filterApplicationCatalog([{...good,labels:{empty:''}}],f,[]).length,1);
});
test('URLs round-trip multi-select bookmarks with bounded invalid input',()=>{
  const f=emptyApplicationFilters();Object.assign(f,{search:'공용 웹',project:'platform',health:['Healthy','Degraded'],operation:['Failed'],labels:['team=platform','region=cc1'],favoritesOnly:true});
  const p=new URLSearchParams();for(const [key,value] of Object.entries(applicationFilterQuery(f)))for(const item of Array.isArray(value)?value:value===null?[]:[value])p.append(key,item);
  assert.deepEqual(readApplicationFilters(p),f);
  assert.deepEqual(readApplicationFilters(new URLSearchParams('sync=Synced&sync=Synced&sync=invalid&labels=bad&favorites=false')).sync,['Synced']);
  assert.deepEqual(readApplicationFilters(new URLSearchParams('labels=bad%20key')).labels,[]);
});
test('favorites persist per subject, handle corrupt data, normalize and reject unavailable storage',()=>{
  const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  writeArgoFavorites(storage,'user-a',['web','web','pilot','../bad']);writeArgoFavorites(storage,'user-b',['agent']);
  assert.deepEqual(readArgoFavorites(storage,'user-a'),['web','pilot']);assert.deepEqual(readArgoFavorites(storage,'user-b'),['agent']);
  assert.notEqual(argoFavoritesKey('user-a'),argoFavoritesKey('user-b'));
  values.set(argoFavoritesKey('user-a'),'{broken');assert.deepEqual(readArgoFavorites(storage,'user-a'),[]);
  assert.deepEqual(readArgoFavorites({getItem:()=>{throw Error('unexpected read');}},''),[]);
  assert.throws(()=>writeArgoFavorites({setItem:()=>{throw Error('denied');}},'user-a',['web']));
  assert.throws(()=>readArgoFavorites({getItem:()=>{throw Error('denied');}},'user-a'));
});
