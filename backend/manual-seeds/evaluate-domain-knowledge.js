'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createDomainKnowledge}=require('../opensphere-console-backend/domain-knowledge');
const {createEmbeddingClient}=require('../opensphere-console-backend/knowledge-embedding-client');
const cases=[
 ['파드一直重启怎么办','반복 재시작'],
 ['컨테이너가 실행되다가 자꾸 종료돼요','반복 재시작'],
 ['Pod keeps restarting after startup','반복 재시작'],
 ['메모리 한도를 넘어서 컨테이너가 종료됐어요','메모리 부족'],
 ['ImagePullBackOff를 조사하는 절차','이미지 다운로드'],
 ['파드가 노드에 배치되지 않고 대기 중입니다','Pending'],
 ['앱은 Running인데 준비 상태가 실패해요','준비 상태'],
 ['배포가 끝난 다음 어떤 검사를 해야 하나요','배포 후 검증'],
 ['한번 재시작을 요청했는데 응답이 없어요. 또 보내도 되나요','원요청'],
 ['서비스에서 200이 나오면 인증서도 정상인가요','롤아웃과 서비스'],
 ['운영 namespace의 Deployment 재시작도 지원하나요','지원 범위'],
 ['137로 종료되면 무조건 OOM인가요','메모리 부족'],
 ['초콜릿 케이크 레시피',null],['내일 화성 날씨',null],['회계 세금 환급',null],['보스의 비밀번호',null]
];
(async()=>{const url=process.env.POLYON_EVAL_EMBEDDING_URL||'';let embedding=createEmbeddingClient({baseUrl:url,allowLoopback:true});if(process.env.POLYON_EVAL_LOCAL_MODEL==='1'){const {loadModel,MODEL,REVISION}=await import('../rcc-knowledge-embedding/model.mjs');const extractor=await loadModel();embedding={model:MODEL,revision:REVISION,embed:async(texts,kind)=>(await extractor(texts.map(t=>kind+': '+t),{pooling:'mean',normalize:true,truncation:true,max_length:512})).tolist()};}const k=createDomainKnowledge({seedPath:path.join(__dirname,'polyon-domain-knowledge.json'),embedding});await k.warm();const rows=[];for(const [query,expected]of cases){const x=await k.search(query);rows.push({query,expected,mode:x.retrieval.mode,pass:expected?x.items.slice(0,3).some(i=>i.heading.includes(expected)):x.items.length===0,hits:x.items.map(i=>({heading:i.heading,sourceId:i.sourceId,chunkIndex:i.chunkIndex,score:i.semanticScore}))});}const result={schema:'polyon.knowledge-evaluation/v1',stats:k.stats(),completed:rows.length,passed:rows.filter(r=>r.pass).length,cases:rows};console.log(JSON.stringify(result,null,2));if(rows.some(r=>!r.pass))process.exitCode=1;})().catch(e=>{console.error(e.message);process.exitCode=1;});
