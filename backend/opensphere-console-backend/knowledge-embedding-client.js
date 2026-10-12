'use strict';
const MODEL='Xenova/multilingual-e5-small',REVISION='761b726dd34fb83930e26aab4e9ac3899aa1fa78';
function createEmbeddingClient({baseUrl='',fetchImpl=fetch,allowLoopback=false}={}){
 if(!baseUrl)return null;const u=new URL(baseUrl);
 if(u.protocol!=='http:'||u.username||u.password||u.search||u.hash||u.pathname!=='/'||!(u.hostname.endsWith('.svc.cluster.local')||(allowLoopback&&u.hostname==='127.0.0.1')))throw Error('embedding must use a fixed internal service origin');
 return {async embed(texts,kind){const r=await fetchImpl(new URL('/embed',u),{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json'},body:JSON.stringify({texts,kind})});if(!r.ok)throw Error('embedding unavailable');const body=await r.text();if(body.length>512000)throw Error('embedding response too large');const x=JSON.parse(body);if(x.model!==MODEL||x.revision!==REVISION||x.dimension!==384||!Array.isArray(x.vectors)||x.vectors.length!==texts.length||x.vectors.some(v=>!Array.isArray(v)||v.length!==384||v.some(n=>!Number.isFinite(n))||Math.abs(Math.sqrt(v.reduce((s,n)=>s+n*n,0))-1)>0.03))throw Error('embedding contract mismatch');return x.vectors;},model:MODEL,revision:REVISION};
}
module.exports={createEmbeddingClient,MODEL,REVISION};
