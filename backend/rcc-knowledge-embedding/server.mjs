import http from 'node:http';
import {env} from '@huggingface/transformers';
import {loadModel,MODEL,REVISION} from './model.mjs';
env.allowRemoteModels=false;
const extractor=await loadModel();
let busy=false;
const reply=(r,s,x)=>{r.writeHead(s,{'content-type':'application/json','cache-control':'no-store'});r.end(JSON.stringify(x));};
http.createServer(async(q,r)=>{
 if(q.method==='GET'&&q.url==='/health')return reply(r,200,{ready:true,model:MODEL,revision:REVISION,dimension:384});
 if(q.method!=='POST'||q.url!=='/embed')return reply(r,404,{error:'not found'});
 if(busy)return reply(r,429,{error:'embedding busy; lexical fallback available'});
 let size=0,body='';
 try{for await(const part of q){size+=part.length;if(size>48000){reply(r,413,{error:'batch too large'});q.destroy();return;}body+=part;}
 const x=JSON.parse(body);
 if(!['query','passage'].includes(x.kind)||!Array.isArray(x.texts)||x.texts.length<1||x.texts.length>32||x.texts.some(t=>typeof t!=='string'||!t.trim()||t.length>1000)||Object.keys(x).some(k=>!['kind','texts'].includes(k)))return reply(r,400,{error:'invalid bounded embedding input'});
 busy=true;
 const out=await extractor(x.texts.map(t=>`${x.kind}: ${t}`),{pooling:'mean',normalize:true,truncation:true,max_length:512});
 reply(r,200,{model:MODEL,revision:REVISION,dimension:384,vectors:out.tolist()});
 }catch(e){reply(r,500,{error:'embedding failed'});}finally{busy=false;}
}).listen(8080,'0.0.0.0');
