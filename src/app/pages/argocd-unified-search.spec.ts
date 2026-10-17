import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addApplicationCondition, applicationConditions, applicationFilterQuery, applicationSearchInput, applicationSearchSuggestions, emptyApplicationFilters, filterApplicationCatalog, readApplicationFilters, removeApplicationCondition } from './argocd-native-model.ts';
import type { ArgoApplication, ApplicationSearchField } from './argocd-native-model.ts';
const web:ArgoApplication={name:'web',label:'중앙 관리 웹',available:true,state:'Healthy',health:'Healthy',sync:'Synced',freshness:'Fresh',project:'platform',destinationNamespace:'prod',destinationServer:'https://cluster-a.invalid',repository:'org/main',repositoryUrl:'https://git.invalid/org/main.git',targetRevision:'main',autoSync:false,labels:{team:'platform',region:'cc1',empty:''},annotationKeys:['example.io/owner','rcc.polyon.io/delivery-owner'],annotations:{'rcc.polyon.io/delivery-owner':'argocd'}};
const apps:ArgoApplication[]=[web,{...web,name:'pilot',project:'platform',destinationNamespace:'test',destinationServer:'https://cluster-b.invalid',repository:'org/other',repositoryUrl:'https://git.invalid/org/other.git',targetRevision:'release/1',autoSync:true,labels:{team:'platform',region:'cc2'},annotationKeys:[],annotations:{}},{...web,name:'agent',label:'공용 폴 (Pol) 에이전트',project:'agents',labels:{team:'agents',region:'cc1'}},{...web,name:'unavailable',available:false,autoSync:undefined}];
const names=(f:ReturnType<typeof emptyApplicationFilters>)=>filterApplicationCatalog(apps,f,[]).map(a=>a.name);
const add=(field:ApplicationSearchField,value:string)=>addApplicationCondition(emptyApplicationFilters(),{field,value});
test('metadata fields match exact values rather than ambiguous free text',()=>{
 for(const [field,value,expected] of [
  ['project','platform',['web','pilot','unavailable']],['namespace','prod',['web','agent','unavailable']],['cluster','https://cluster-b.invalid',['pilot']],['repository','https://git.invalid/org/other.git',['pilot']],['revision','release/1',['pilot']],['autosync','enabled',['pilot']],['autosync','disabled',['web','agent']],['autosync','unknown',['unavailable']],['annotation','example.io/owner',['web','agent','unavailable']],['annotation','rcc.polyon.io/delivery-owner=argocd',['web','agent','unavailable']],
 ] as Array<[ApplicationSearchField,string,string[]]>)assert.deepEqual(names(add(field,value)),expected,field);
 assert.deepEqual(names(add('namespace','pro')),[]);
});
test('multi-value OR within a field, AND across fields, favorites and status compose',()=>{
 let f=add('project','platform');f=addApplicationCondition(f,{field:'project',value:'agents'});f=addApplicationCondition(f,{field:'namespace',value:'test'});
 assert.deepEqual(names(f),['pilot']);f=addApplicationCondition(f,{field:'namespace',value:'prod'});assert.equal(names(f).length,4);
 f.health=['Healthy'];assert.deepEqual(names(f),['web','pilot','agent']);f.favoritesOnly=true;assert.deepEqual(filterApplicationCatalog(apps,f,['agent']).map(a=>a.name),['agent']);
});
test('label presence, empty value, OR same key and AND different keys remain precise',()=>{
 let f=add('label','team');assert.equal(names(f).length,4);f=addApplicationCondition(f,{field:'label',value:'empty='});assert.deepEqual(names(f),['web','unavailable']);
 f=add('label','team=platform');f=addApplicationCondition(f,{field:'label',value:'team=agents'});f=addApplicationCondition(f,{field:'label',value:'region=cc1'});assert.deepEqual(names(f),['web','agent','unavailable']);
 assert.deepEqual(names(add('label','toString')),[]);
});
test('annotation presence never pretends to search hidden private values',()=>{
 assert.deepEqual(names(add('annotation','example.io/owner=private')),[]);
 let f=add('annotation','example.io/owner');f=addApplicationCondition(f,{field:'annotation',value:'missing'});assert.deepEqual(names(f),[]);
});
test('legacy bookmarks and new multi-value metadata conditions round-trip without losing old fast filters',()=>{
 const original=new URLSearchParams('project=platform&project=agents&labels=team%3Dplatform&namespace=prod&namespace=test&revision=main&autosync=disabled&annotation=example.io%2Fowner&cluster=https%3A%2F%2Fcluster-a.invalid&repository=https%3A%2F%2Fgit.invalid%2Forg%2Fmain.git&sync=Synced&health=Healthy&favorites=true&search=%ED%8F%B4');
 const f=readApplicationFilters(original),p=new URLSearchParams();for(const[k,v]of Object.entries(applicationFilterQuery(f)))for(const value of Array.isArray(v)?v:v==null?[]:[v])p.append(k,value);
 assert.deepEqual(readApplicationFilters(p),f);assert.equal(f.conditions.length,8);assert.equal(f.search,'폴');assert.equal(f.favoritesOnly,true);
 assert.equal(applicationConditions(readApplicationFilters(new URLSearchParams('project=platform&project=platform'))).length,1);
 const invalid=readApplicationFilters(new URLSearchParams('autosync=oops&cluster=%00&revision=&labels=bad%20key'));assert.deepEqual(invalid.conditions,[]);assert.deepEqual(invalid.labels,[]);
});
test('individual chip removal, duplicate prevention and obsolete selected values are stable',()=>{
 let f=add('project','platform');f=addApplicationCondition(f,{field:'project',value:'agents'});f=addApplicationCondition(f,{field:'project',value:'agents'});assert.equal(applicationConditions(f).length,2);
 f=removeApplicationCondition(f,{field:'project',value:'platform'});assert.deepEqual(names(f),['agent']);assert.equal(applicationConditions(f).length,1);
 f=add('namespace','no-longer-exists');assert.deepEqual(names(f),[]);assert.equal(applicationConditions(f)[0].value,'no-longer-exists');
});
test('autocomplete exposes actual distinct values, composable counts and excludes selected conditions',()=>{
 const suggestions=applicationSearchSuggestions(apps,emptyApplicationFilters(),[],'namespace:');assert.deepEqual(suggestions.map(s=>s.value),['prod','test']);assert.equal(suggestions.find(s=>s.value==='test')?.count,1);
 let f=add('namespace','test');assert.equal(applicationSearchSuggestions(apps,f,[],'namespace:').some(s=>s.value==='test'),false);
 f=addApplicationCondition(f,{field:'project',value:'agents'});assert.equal(applicationSearchSuggestions(apps,f,[],'namespace:').find(s=>s.value==='prod')?.count,1);
 assert.equal(applicationSearchSuggestions(apps,f,[],'annotation:').some(s=>s.value.includes('private')),false);
 assert.deepEqual(applicationSearchSuggestions([],emptyApplicationFilters(),[],'repository:'),[]);
});
test('field aliases accept Korean names and repository URL colons without destructive parsing',()=>{
 assert.deepEqual(applicationSearchInput('프로젝트: platform'),{field:'project',value:'platform'});
 assert.deepEqual(applicationSearchInput('repo:https://git.invalid/x'),{field:'repository',value:'https://git.invalid/x'});
 assert.equal(applicationSearchInput('https://git.invalid/x'),null);assert.equal(applicationSearchInput('unknown:value'),null);
 assert.equal(applicationSearchSuggestions(apps,emptyApplicationFilters(),[],'폴')[0].kind,'text');
});
test('free search includes repository, revision and bounded public metadata, never mutates input',()=>{
 const original=JSON.stringify(apps),f=emptyApplicationFilters();f.search='release/1';assert.deepEqual(names(f),['pilot']);f.search='폴';assert.deepEqual(names(f),['agent']);f.search='example.io/owner';assert.deepEqual(names(f),['web','agent','unavailable']);assert.equal(JSON.stringify(apps),original);
});
