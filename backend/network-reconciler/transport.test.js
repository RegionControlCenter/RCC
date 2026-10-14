'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),https=require('node:https'),http=require('node:http');
const {kubernetes}=require('./server');
test('actual DELETE transport sends preconditions as a body, not as the next request on a reused connection',async()=>{
 const received=[];
 const server=http.createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;received.push({method:req.method,type:req.headers['content-type'],body:JSON.parse(body)});res.setHeader('content-type','application/json');res.end(JSON.stringify({kind:'Status',status:'Success'}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const read=fs.readFileSync,request=https.request;
 fs.readFileSync=(path,...args)=>String(path).startsWith('/var/run/secrets/kubernetes.io/serviceaccount/')?(args[0]==='utf8'?'isolated-fixture':Buffer.from('isolated-fixture')):read(path,...args);
 https.request=(url,options,callback)=>http.request({hostname:'127.0.0.1',port:server.address().port,path:new URL(url).pathname,method:options.method,headers:options.headers},callback);
 try{
  const body={apiVersion:'v1',kind:'DeleteOptions',preconditions:{uid:'12345678-1234-4123-8123-123456789abc',resourceVersion:'7'}};
  await kubernetes('DELETE','/apis/networking.k8s.io/v1/namespaces/polyon-rcc-change/ingresses/test',body);
  await kubernetes('DELETE','/apis/networking.k8s.io/v1/namespaces/polyon-rcc-change/ingresses/test',body);
  assert.equal(received.length,2);for(const r of received){assert.equal(r.method,'DELETE');assert.equal(r.type,'application/json');assert.deepEqual(r.body,body);}
 }finally{fs.readFileSync=read;https.request=request;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
