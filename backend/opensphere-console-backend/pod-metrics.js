'use strict';
// Fixed Pod queries. Namespace access and current UID are checked by the caller.
function createPodMetricsClient({baseUrl,fetchImpl=fetch,now=Date.now}) {
 const base=new URL(baseUrl);
 if(base.protocol!=='http:'||!base.hostname.endsWith('.svc.cluster.local')||base.pathname!=='/'||base.username||base.password||base.search||base.hash)throw new Error('Pod metrics require configured cluster-local origin');
 async function query(expression,bounds) {
  const u=new URL('/api/v1/'+(bounds?'query_range':'query'),base);u.searchParams.set('query',expression);
  if(bounds)for(const [k,v] of Object.entries(bounds))u.searchParams.set(k,String(v));
  const response=await fetchImpl(u,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw {code:502,msg:'Pod metric source unavailable'};
  let bytes=0;const chunks=[];for await(const chunk of response.body){bytes+=chunk.length;if(bytes>512*1024)throw {code:502,msg:'Pod metric response too large'};chunks.push(Buffer.from(chunk));}
  const value=JSON.parse(Buffer.concat(chunks));if(value.status!=='success'||!Array.isArray(value.data?.result))throw {code:502,msg:'Pod metrics unavailable'};return value.data.result;
 }
 async function fetchPodMetrics(pod,range) {
  const {namespace,name,uid,creationTimestamp}=pod.metadata||{};
  if(!/^[a-z0-9-]{1,63}$/.test(namespace||'')||! /^[a-z0-9][a-z0-9.-]{0,252}$/.test(name||'')||! /^[0-9a-f-]{36}$/i.test(uid||''))throw {code:400,msg:'invalid Pod identity'};
  const duration={'1h':3600,'12h':43200,'24h':86400}[range];const born=Date.parse(creationTimestamp)/1000,end=now()/1000;
  if(!duration||!Number.isFinite(born)||born>end)throw {code:400,msg:'invalid Pod metric time range'};
  const labels=`namespace=${JSON.stringify(namespace)},pod=${JSON.stringify(name)}`;
  const identity=await query(`kube_pod_info{${labels},uid=${JSON.stringify(uid)}}`);
  if(identity.length!==1||identity[0].metric?.uid!==uid)throw {code:503,msg:'Current Pod metric identity absent or ambiguous'};
  const identityFresh=await query(`max(timestamp(kube_pod_info{${labels},uid=${JSON.stringify(uid)}}))`);const sample=Number(identityFresh[0]?.value?.[1]);if(!Number.isFinite(sample)||end-sample>180)throw {code:503,msg:'Pod metric identity is stale'};
  const bounds={start:Math.max(born,end-duration),end,step:Math.max(60,Math.ceil(duration/60))};
  const selector=`{${labels},container!="",container!="POD",image!=""}`;
  // max by container removes duplicate scrape jobs before summing the Pod.
  const expressions={cpuCores:`sum(max by (container) (rate(container_cpu_usage_seconds_total${selector}[5m])))`,memoryWorkingSetBytes:`sum(max by (container) (container_memory_working_set_bytes${selector}))`};
  const rows=new Map();let latestRawSample=null;
  for(const [key,expression] of Object.entries(expressions)) {
   const selected=key==='cpuCores'?{...bounds,start:Math.max(bounds.start,born+300)}:bounds;const series=selected.start>end?[]:await query(expression,selected);if(series.length>1)throw {code:502,msg:'ambiguous Pod aggregate'};
   for(const [t,v] of series[0]?.values||[]) {const stamp=Number(t),number=Number(v);if(!Number.isFinite(stamp)||stamp<selected.start||stamp>end+5||!Number.isFinite(number)||number<0)continue;const row=rows.get(stamp)||{timestamp:new Date(stamp*1000).toISOString(),cpuCores:null,memoryWorkingSetBytes:null};row[key]=number;rows.set(stamp,row);}
  }
  const fresh=await query(`max(timestamp(container_memory_working_set_bytes${selector}))`);const raw=Number(fresh[0]?.value?.[1]);if(Number.isFinite(raw))latestRawSample=raw;
  if(rows.size>65)throw {code:502,msg:'Pod metric point bound exceeded'};
  const points=[...rows].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
  return {schemaVersion:'polyon.pod.metrics/v1',namespace,pod:name,uid,range,generatedAt:new Date(end*1000).toISOString(),resolutionSeconds:bounds.step,source:{name:'Prometheus',mode:'readonly-fixed-queries'},freshness:latestRawSample!==null&&end-latestRawSample<180?'fresh':'stale',latestSampleAt:latestRawSample===null?null:new Date(latestRawSample*1000).toISOString(),points,latest:points.at(-1)||null,warnings:['Pod container CPU cores and working-set memory only; not proof of OOM or business health. CPU five-minute rate is withheld for the first five minutes after current Pod creation; short-lived Pods may have no CPU rate. Missing data is not zero. History is restricted to current Pod creation time.']};
 }
 return {fetchPodMetrics};
}
module.exports={createPodMetricsClient};
