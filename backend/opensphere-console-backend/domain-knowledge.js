'use strict';
const fs=require('node:fs'),{createHash}=require('node:crypto');
const hash=x=>'sha256:'+createHash('sha256').update(x).digest('hex');
const ALIASES=[['crashloopbackoff','반복 재시작','계속 죽','재시작 반복','다시 죽','keeps restarting'],['oomkilled','메모리 부족','메모리 초과','out of memory'],['imagepullbackoff','이미지 다운로드','이미지 못','image pull'],['pending','스케줄링','파드 대기','배치 안','scheduling'],['readiness','준비 상태','준비 실패','ready 안'],['배포 검증','배포 후','deployment_verify','롤아웃','rollout'],['원요청','중복','타임아웃','request_status','timeout'],['승인','재시작 요청','deployment_restart_request'],['host_metrics','호스트 지표','메모리 사용률','prometheus']];
const STOP=new Set(['어떻게','무엇','확인','알려','우리','대한','있나','있나요','the','and','for','what','how','does','please','현재']);
function terms(text){const s=String(text).normalize('NFKC').toLowerCase();const t=s.match(/[a-z0-9_.-]+|[가-힣]+/g)||[];const out=new Set(t.filter(x=>x.length>1&&!STOP.has(x)));for(const x of t.filter(x=>/[가-힣]/.test(x)&&x.length>=3&&!STOP.has(x)))for(let i=0;i<x.length-1;i++)out.add(x.slice(i,i+2));return out;}
function expanded(q){const s=q.toLowerCase();return q+' '+ALIASES.filter(g=>g.some(x=>s.includes(x))).map(g=>g[0]).join(' ');}
function createDomainKnowledge({seedPath,embedding=null}){
 const seed=JSON.parse(fs.readFileSync(seedPath,'utf8'));if(seed.schema!=='polyon.domain-knowledge/v1')throw Error('unsupported domain knowledge schema');
 const docs=[],chunks=[],seen=new Set();
 for(const raw of seed.documents||[]){if(raw.status!=='active')continue;if(raw.product!=='PolyON'||raw.environment!=='cc1'||raw.visibility!=='console-authenticated'||!/^polyon-cc1\/[a-z0-9-]+$/.test(raw.sourceId)||seen.has(raw.sourceId)||typeof raw.content!=='string'||raw.checksum!==hash(raw.content))throw Error('domain source provenance/scope invalid');seen.add(raw.sourceId);
 const revision=hash(raw.content);const d={...raw,revision};delete d.content;docs.push(d);
 const sections=raw.content.split(/\n(?=## )/);let chunkIndex=0;
 for(const sec of sections){const heading=sec.split('\n')[0].replace(/^#+ /,'');for(let start=0;start<sec.length;start+=420){const content=sec.slice(start,start+500);if(!content.trim())continue;const row={...d,heading,chunkIndex:chunkIndex++,content,citation:`${raw.sourceId}#chunk-${chunkIndex-1}@${revision}`,tokens:terms(expanded(heading+' '+content))};chunks.push(row);}}
 }
 if(!docs.length||chunks.length>256)throw Error('empty or oversized domain corpus');
 let vectors=null,initializing=null,lastAttempt=0,state=embedding?'warming':'lexical-only',activeEmbedding=null,vectorIdentity=null;
 async function selectEmbedding(){
  let next;try{next=embedding?.current?await embedding.current():embedding;}catch{activeEmbedding=null;vectors=null;vectorIdentity=null;state='unavailable';return null;}
  const identity=next?`${next.model}:${next.revision}`:null;
  if(identity!==vectorIdentity){vectors=null;vectorIdentity=identity;lastAttempt=0;state=next?'warming':'lexical-only';}
  activeEmbedding=next;return next;
 }
 async function warm(){
  const selected=await selectEmbedding();if(!selected||vectors)return;
  const identity=vectorIdentity;if(initializing?.identity===identity)return initializing.promise;
  lastAttempt=Date.now();const job={identity,promise:null};
  job.promise=(async()=>{try{
   const all=[];for(let i=0;i<chunks.length;i+=16){if(vectorIdentity!==identity)return;all.push(...await selected.embed(chunks.slice(i,i+16).map(c=>`${c.title}: ${c.heading}\n${c.content}`.slice(0,1000)),'passage'));}
   if(!all.length||all.some(v=>!Array.isArray(v)||v.length!==all[0].length||v.some(n=>!Number.isFinite(n))))throw Error('inconsistent embedding index');
   if(vectorIdentity===identity){vectors=all;state='ready';}
  }catch{if(vectorIdentity===identity)state='unavailable';}finally{if(initializing===job)initializing=null;}})();
  initializing=job;return job.promise;
 }
 const df=new Map();for(const c of chunks)for(const t of c.tokens)df.set(t,(df.get(t)||0)+1);
 async function search(q,limit=8){const selected=await selectEmbedding();if(selected&&!vectors&&initializing?.identity!==vectorIdentity&&Date.now()-lastAttempt>30000)void warm();q=String(q).trim().slice(0,200);if(!q)return {items:[],retrieval:{mode:'none',semanticState:state}};const qt=terms(expanded(q));let qv=null;const index=vectors,identity=vectorIdentity;if(index&&selected)try{const vector=(await selected.embed([q],'query'))[0];if(vectorIdentity===identity&&vector?.length===index[0].length){qv=vector;state='ready';}else if(vectorIdentity===identity){vectors=null;state='warming';}}catch{if(vectorIdentity===identity)state='unavailable';}
 const rows=chunks.map((c,i)=>{let lexical=0;for(const t of qt)if(c.tokens.has(t))lexical+=Math.log(1+(chunks.length-(df.get(t)||0)+.5)/((df.get(t)||0)+.5));const similarity=qv?index[i].reduce((s,v,j)=>s+v*qv[j],0):null;return {c,i,lexical,similarity};});
 const lex=rows.filter(r=>r.lexical>0).sort((a,b)=>b.lexical-a.lexical),sem=qv?rows.filter(r=>r.similarity>=.80).sort((a,b)=>b.similarity-a.similarity):[];
 const lr=new Map(lex.map((r,i)=>[r.i,i+1])),sr=new Map(sem.map((r,i)=>[r.i,i+1]));
 const ranked=rows.filter(r=>r.lexical>=1.5||(r.similarity!==null&&r.similarity>=.86)).map(r=>({...r,score:(lr.has(r.i)?1/(60+lr.get(r.i)):0)+(sr.has(r.i)?1/(60+sr.get(r.i)):0)})).sort((a,b)=>b.score-a.score||b.lexical-a.lexical||a.c.sourceId.localeCompare(b.c.sourceId)||a.c.chunkIndex-b.c.chunkIndex);
 const perDoc=new Map(),items=[];for(const r of ranked){if((perDoc.get(r.c.sourceId)||0)>=3)continue;perDoc.set(r.c.sourceId,(perDoc.get(r.c.sourceId)||0)+1);const {tokens,...c}=r.c;items.push({...c,excerpt:c.content,score:Number(r.score.toFixed(6)),lexicalScore:Number(r.lexical.toFixed(4)),semanticScore:r.similarity===null?null:Number(r.similarity.toFixed(4)),chunkMetadata:{chunkIndex:c.chunkIndex,sourceId:c.sourceId,revision:c.revision}});if(items.length>=Math.min(8,limit))break;}
 return {items,retrieval:{mode:qv?'hybrid-rrf':'lexical',semanticState:state,model:selected?.model||null,modelRevision:selected?.revision||null,corpusRevision:hash(JSON.stringify(docs)),environment:'cc1',product:'PolyON',documentCount:docs.length,chunkCount:chunks.length,degraded:!qv,warning:!qv?'Semantic search unavailable/not ready; lexical results only':null},grounding:'Procedure knowledge, not live health. Cite sourceId/revision/chunkIndex; unsupported questions require explicit uncertainty.'};
 }
 function detail(id){const d=docs.find(x=>x.sourceId===id);if(!d)return null;return {item:d,chunks:chunks.filter(c=>c.sourceId===id).map(c=>({content:c.content,chunkIndex:c.chunkIndex,metadata:{sourceId:id,chunkIndex:c.chunkIndex,revision:c.revision,citation:c.citation,heading:c.heading}})),actionBindings:[]};}
 return {search,detail,warm,stats:()=>({documentCount:docs.length,chunkCount:chunks.length,semanticState:state})};
}
module.exports={createDomainKnowledge,terms,expanded};
