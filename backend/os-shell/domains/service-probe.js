'use strict';
const http=require('node:http');
function probeService(service,{request=http.request}={}){
 const ip=service.spec?.clusterIP,port=service.spec?.ports?.find(p=>(p.protocol||'TCP')==='TCP')?.port;
 // Only assigned IPv4 Kubernetes ClusterIP, never an ExternalName, arbitrary URL or redirect.
 if((service.spec?.type||'ClusterIP')!=='ClusterIP'||!/^10\.43\.\d{1,3}\.\d{1,3}$/.test(ip||'')||ip.split('.').some(x=>Number(x)>255)||!Number.isInteger(port)||port<1||port>65535)throw {code:409,msg:'service requires an assigned supported ClusterIP and TCP port'};
 return new Promise((resolve,reject)=>{const req=request({host:ip,port,path:'/',method:'GET',timeout:5000,headers:{accept:'text/plain, application/json'}},res=>{const result={service:service.metadata?.name,namespace:service.metadata?.namespace,port,path:'/',status:res.statusCode,verified:res.statusCode>=200&&res.statusCode<300,redirectFollowed:false,scope:'Connected service root HTTP response only; business correctness and public TLS unverified'};res.destroy();resolve(result);});req.on('timeout',()=>req.destroy(new Error('service verification timed out')));req.on('error',reject);req.end();});
}
module.exports={probeService};
