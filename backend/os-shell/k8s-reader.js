'use strict';
const fs=require('node:fs');
function createK8sGet({fetchImpl=fetch,apiBase='https://kubernetes.default.svc',tokenPath='/var/run/secrets/kubernetes.io/serviceaccount/token'}={}){
 return async(path,{text=false}={})=>{
  if(!/^\/(api|apis)\//.test(path)||/\/(secrets|exec|attach|portforward|proxy)(\/|\?|$)/.test(path))throw {code:403,msg:'OS Shell Kubernetes path is not readable'};
  const response=await fetchImpl(apiBase+path,{method:'GET',headers:{authorization:'Bearer '+fs.readFileSync(tokenPath,'utf8').trim(),accept:text?'text/plain, */*':'application/json'},signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw {code:response.status===404?404:response.status===403?403:502,msg:'Kubernetes API answered '+response.status};
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>1024*1024)throw {code:502,msg:'Kubernetes observation exceeds bounded size'};chunks.push(Buffer.from(chunk));}
  const value=Buffer.concat(chunks).toString('utf8');return text?value:JSON.parse(value);
 };
}
module.exports={createK8sGet};
