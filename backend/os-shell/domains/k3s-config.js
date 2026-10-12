'use strict';
const {createHash}=require('node:crypto');
const fail=msg=>{throw {code:400,msg};};
// First supported configuration surface is deliberately small and typed.
// A plan is not an executable operation; host execution must bind the observed
// pre-state digest and an approved maintenance policy before accepting it.
function normalize(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['tlsSans','maxPods','podPidsLimit'].includes(k)))fail('unsupported k3s option');
 if(!Object.keys(args).length)fail('at least one k3s option is required');
 const out={};
 if(args.tlsSans!==undefined){if(!Array.isArray(args.tlsSans)||args.tlsSans.length<1||args.tlsSans.length>16||args.tlsSans.some(x=>typeof x!=='string'||!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(x)||x.length>253))fail('tlsSans must be 1-16 DNS hostnames');out['tls-san+']=[...new Set(args.tlsSans)].sort();}
 const kubelet=[];
 for(const [key,flag,min,max] of [['maxPods','max-pods',10,250],['podPidsLimit','pod-max-pids',100,32768]])if(args[key]!==undefined){if(!Number.isInteger(args[key])||args[key]<min||args[key]>max)fail(key+' is outside allowed range');kubelet.push(flag+'='+args[key]);}
 if(kubelet.length)out['kubelet-arg+']=kubelet;
 return out;
}
function plan(args){const values=normalize(args);const content=JSON.stringify(values,null,2)+'\n';return {schema:'polyon.k3s.config-plan/v1',path:'/etc/rancher/k3s/config.yaml.d/90-polyon-managed.yaml',content,contentDigest:'sha256:'+createHash('sha256').update(content).digest('hex'),service:'k3s.service',applied:false,verified:false,prerequisites:['fresh host-reported current file digest','node execution capability enabled','approved maintenance policy and explicit operator approval','durable backup and rollback','service active and Kubernetes node Ready verification'],executionAvailable:null,executionStatus:'not checked by this planning command; use node_config_status'};}
module.exports={normalize,plan};
