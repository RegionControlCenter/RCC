'use strict';

// Fixed, administrator-only management surface. Never proxy arbitrary JMAP or
// expose credentials, mailbox contents, private keys, roles editing or upstream URLs.
const fs=require('node:fs');
const BASE='/api/platform/mail';
const DOMAIN_PROPS=['id','name','description','isEnabled','createdAt','dnsZoneFile'];
const ACCOUNT_PROPS=['id','@type','emailAddress','description','domainId','roles','permissions','quotas','usedDiskQuota'];
const QUEUE_PROPS=['id','returnPath','size','createdAt','nextRetry','recipients'];
const ID=/^[a-zA-Z0-9_-]{1,100}$/;
const text=(v,n=400)=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n):'';
const failure=(code,error)=>Object.assign(new Error(error),{code});
function keys(object,allowed){if(!object||typeof object!=='object'||Array.isArray(object)||Object.keys(object).some(k=>!allowed.includes(k)))throw failure(400,'지원하지 않는 입력입니다.');}
function domainName(value){if(typeof value!=='string'||value.length>253||!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value))throw failure(400,'올바른 도메인 이름을 입력하십시오.');return value;}
function password(value){if(typeof value!=='string'||value.length<16||value.length>256||/[\r\n\x00]/.test(value))throw failure(400,'새 비밀번호는 16~256자로 입력하십시오.');return value;}
function quota(value){if(!Number.isInteger(value)||value<1||value>100)throw failure(400,'메일함 용량은 1~100 GiB로 입력하십시오.');return value*1073741824;}
function managed(a){return a?.['@type']==='User'&&a?.roles?.['@type']==='User'&&['Inherit','Merge',undefined].includes(a?.permissions?.['@type']);}
function account(a){return {id:a.id,email:text(a.emailAddress,254),description:text(a.description),domainId:a.domainId,
  quotaBytes:Number.isSafeInteger(a.quotas?.maxDiskQuota)?a.quotas.maxDiskQuota:null,
  usedBytes:Number.isSafeInteger(a.usedDiskQuota)?a.usedDiskQuota:null,
  enabled:a.permissions?.disabledPermissions?.authenticate!==true,managed:managed(a)};}
function domain(d){return {id:d.id,name:text(d.name,253),description:text(d.description),enabled:d.isEnabled===true,createdAt:d.createdAt||null,dnsZoneFile:typeof d.dnsZoneFile==='string'?d.dnsZoneFile.slice(0,65536):''};}
function queued(q){return {id:q.id,from:text(q.returnPath,254),size:Number.isSafeInteger(q.size)?q.size:null,createdAt:q.createdAt||null,nextRetry:q.nextRetry||null,
  recipients:Object.entries(q.recipients||{}).slice(0,100).map(([email,r])=>({email:text(email,254),retryCount:r.retryCount||0,nextRetry:r.retryDue||null,status:text(r.status?.['@type']||'Unknown',60),detail:text(r.status?.response?.message||r.status?.details||'',300)}))};}
function operational(r){
  if(r?.schemaVersion!=='polyon.mail.operations/v1'||!Number.isFinite(Date.parse(r.checkedAt)))return null;
  const targets=(Array.isArray(r.outbound25?.targets)?r.outbound25.targets:[]).filter(t=>['gmail-smtp-in.l.google.com','mx1.improvmx.com'].includes(t.host)).map(t=>({host:t.host,connected:t.connected===true}));
  return {checkedAt:r.checkedAt,server:{version:r.server?.image?.endsWith('@sha256:254ce5d7f3dbe4bb628ce2c7912e664ecb1c3466db79907f4a44d9a00117776b')?'0.16.26':null},
    outbound25:{reachable:targets.some(t=>t.connected),targets},backup:r.backup?{timestamp:text(r.backup.timestamp,40),bytes:Number.isSafeInteger(r.backup.bytes)?r.backup.bytes:null,downloadHashVerified:r.backup.downloadHashVerified===true,decryptHashVerified:r.backup.decryptHashVerified===true}:null};
}

function createStalwartClient({url=process.env.RCC_STALWART_URL||'http://stalwart-primary.polyon-mail.svc.cluster.local:8080',credentialFile=process.env.RCC_STALWART_CREDENTIAL_FILE,fetchImpl=fetch}={}){
  const target=new URL('/jmap/',url);
  return async(method,args)=>{
    let credential;try{credential=JSON.parse(fs.readFileSync(credentialFile,'utf8'));}catch{throw failure(503,'Stalwart 관리 연결이 아직 구성되지 않았습니다.');}
    if(!credential.username||!credential.password)throw failure(503,'Stalwart 관리 연결을 확인하십시오.');
    let r;try{r=await fetchImpl(target,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json','X-Forwarded-For':'127.0.0.1',Authorization:'Basic '+Buffer.from(credential.username+':'+credential.password).toString('base64')},body:JSON.stringify({using:['urn:ietf:params:jmap:core','urn:stalwart:jmap'],methodCalls:[[method,args,'r']]})});}catch{throw failure(502,'메일 서버의 응답을 확인하지 못했습니다. 변경 요청은 다시 보내기 전에 목록에서 결과를 확인하십시오.');}
    if(!r.ok)throw failure(502,'메일 서버 관리 연결을 확인하십시오.');
    let data;try{data=await r.json();}catch{throw failure(502,'메일 서버 응답 형식이 올바르지 않습니다.');}
    const result=data.methodResponses?.find(x=>x[2]==='r');
    if(!result||result[0]!==method||['notCreated','notUpdated','notDestroyed'].some(k=>Object.keys(result[1]?.[k]||{}).length))throw failure(502,'메일 서버가 요청을 적용하지 못했습니다. 목록을 새로 확인하십시오.');
    return result[1];
  };
}

function createBrokerClient({url=process.env.RCC_STALWART_BROKER_URL,tokenFile=process.env.RCC_STALWART_BROKER_TOKEN_FILE,fetchImpl=fetch}={}){
  return async(path,body,actor,requestId)=>{
    let token;try{token=fs.readFileSync(tokenFile,'utf8').trim();}catch{throw failure(503,'메일 변경 관리 연결을 확인하십시오.');}
    if(token.length<32)throw failure(503,'메일 변경 관리 연결을 확인하십시오.');
    let response;try{response=await fetchImpl(new URL(BASE+path,url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,Origin:process.env.CONSOLE_PUBLIC_URL||'https://rcc.opl.io.kr','X-OS-Idempotency-Key':requestId,'X-RCC-Actor':text(actor.sub,100)},body:JSON.stringify(body)});}catch{throw failure(502,'변경 결과를 확인하지 못했습니다. 요청을 반복하기 전에 목록을 새로 확인하십시오.');}
    let data;try{data=await response.json();}catch{throw failure(502,'메일 변경 관리 응답을 확인하지 못했습니다.');}
    if(!response.ok)throw failure([400,403,404,409,413,503].includes(response.status)?response.status:502,text(data.error,400)||'메일 변경을 적용하지 못했습니다.');
    if(data.ok!==true||!ID.test(data.id||''))throw failure(502,'변경 결과를 확인하지 못했습니다. 목록을 새로 확인하십시오.');
    return data;
  };
}

function createStalwartApi({verifyAdmin,call=createStalwartClient(),audit=async()=>{},operationsFile=process.env.RCC_STALWART_OPERATIONS_FILE,proxyWrite=process.env.RCC_STALWART_BROKER_URL?createBrokerClient():null}={}){
  let writeBusy=false;
  const list=async(type,properties)=>{const r=await call(type+'/get',{properties});if(!Array.isArray(r.list)||r.list.length>10000)throw failure(502,'메일 서버 목록을 확인하지 못했습니다.');return r.list;};
  const one=async(type,properties,id)=>{if(!ID.test(id))throw failure(400,'올바르지 않은 식별자입니다.');const r=await call(type+'/get',{ids:[id],properties});const item=r.list?.find(x=>x.id===id);if(!item)throw failure(404,'대상을 찾지 못했습니다.');return item;};
  async function body(req){let size=0,chunks=[];for await(const c of req){size+=c.length;if(size>16384)throw failure(413,'입력이 너무 큽니다.');chunks.push(c);}try{return JSON.parse(Buffer.concat(chunks).toString());}catch{throw failure(400,'입력 형식이 올바르지 않습니다.');}}
  async function reload(){await call('x:Action/set',{create:{reload:{'@type':'ReloadSettings'}}});}
  return {async handle(req,res){
    const u=new URL(req.url,'http://rcc.internal');if(u.pathname!==BASE&&!u.pathname.startsWith(BASE+'/'))return false;
    const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));return true;};
    let writing=false;
    try{
      const actor=await verifyAdmin(req);if(u.search)throw failure(400,'지원하지 않는 검색 매개변수입니다.');
      const segments=u.pathname.slice(BASE.length).split('/').filter(Boolean);const [section,id,action]=segments;
      if(req.method==='GET'&&segments.length<=2){
        if(section==='status'&&!id){
          const [settings,domains,accounts,queue,certificates]=await Promise.all([call('x:SystemSettings/get',{ids:['singleton'],properties:['defaultHostname']}),list('x:Domain',DOMAIN_PROPS),list('x:Account',ACCOUNT_PROPS),list('x:QueuedMessage',QUEUE_PROPS),list('x:Certificate',['id','subjectAlternativeNames','notValidAfter'])]);
          let operations=null;try{operations=operational(JSON.parse(fs.readFileSync(operationsFile,'utf8')));}catch{}
          return send(200,{checkedAt:new Date().toISOString(),connected:true,hostname:text(settings.list?.[0]?.defaultHostname),version:operations?.server?.version||null,versionSource:'verified-image-digest-snapshot',domains:domains.map(domain),mailboxes:accounts.filter(managed).length,queue:queue.length,
            certificates:certificates.map(c=>({names:Object.keys(c.subjectAlternativeNames||{}),expiresAt:c.notValidAfter||null})),operations,
            webmailUrl:'https://webmail.cmars.kr/',adminUrl:'https://mail.cmars.kr/admin',storage:{provider:'OCI Object Storage',blobBucket:'polyon-mail-blobs',backupBucket:'polyon-mail-backups'}});
        }
        if(section==='domains')return send(200,id?domain(await one('x:Domain',DOMAIN_PROPS,id)):{items:(await list('x:Domain',DOMAIN_PROPS)).map(domain)});
        if(section==='accounts')return send(200,id?account(await one('x:Account',ACCOUNT_PROPS,id)):{items:(await list('x:Account',ACCOUNT_PROPS)).map(account)});
        if(section==='queue')return send(200,id?queued(await one('x:QueuedMessage',QUEUE_PROPS,id)):{items:(await list('x:QueuedMessage',QUEUE_PROPS)).map(queued)});
      }
      if(req.method!=='POST')throw failure(405,'지원하지 않는 요청 방식입니다.');
      const origin=process.env.CONSOLE_PUBLIC_URL||'https://rcc.opl.io.kr';
      if(req.headers.origin!==new URL(origin).origin||req.headers['sec-fetch-site']==='cross-site')throw failure(403,'같은 콘솔 화면에서 요청하십시오.');
      const requestId=req.headers['x-os-idempotency-key'];if(typeof requestId!=='string'||!/^[A-Za-z0-9._:-]{8,128}$/.test(requestId))throw failure(400,'요청 식별자가 필요합니다.');
      if(writeBusy)throw failure(409,'다른 메일 관리 변경을 처리 중입니다. 결과를 확인한 뒤 진행하십시오.');writeBusy=true;writing=true;
      const input=await body(req);if(typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.length>300)throw failure(400,'변경 사유를 5~300자로 입력하십시오.');let target=id||'new',result;
      if(proxyWrite){
        const supported=(section==='domains'&&segments.length<=2)||(section==='accounts'&&(segments.length<=2||(segments.length===3&&action==='password')))||(section==='queue'&&segments.length===3&&['retry','cancel'].includes(action));
        if(!supported||(id&&!ID.test(id)))throw failure(404,'지원하지 않는 메일 관리 경로입니다.');
        result=await proxyWrite(u.pathname.slice(BASE.length),input,actor,requestId);
        await audit(actor,{action:'stalwart.'+section+'.'+(action||(id?'update':'create')),target:result.id,requestId,reason:text(input.reason,300)});
        return send(200,{ok:true,id:result.id,requestId});
      }
      if(section==='domains'&&!id&&segments.length===1){
        keys(input,['name','description','reason']);const name=domainName(input.name);
        if((await list('x:Domain',['id','name'])).some(d=>d.name===name))throw failure(409,'이미 등록된 도메인입니다. 목록을 새로 확인하십시오.');
        result=await call('x:Domain/set',{create:{domain:{name,description:text(input.description),isEnabled:true,dkimManagement:{'@type':'Automatic'},certificateManagement:{'@type':'Manual'},dnsManagement:{'@type':'Manual'}}}});target=result.created?.domain?.id;await reload();
      }else if(section==='domains'&&id&&!action&&segments.length===2){
        keys(input,['description','enabled','reason']);await one('x:Domain',DOMAIN_PROPS,id);if(typeof input.enabled!=='boolean')throw failure(400,'도메인 사용 여부를 선택하십시오.');
        await call('x:Domain/set',{update:{[id]:{description:text(input.description),isEnabled:input.enabled}}});await reload();
      }else if(section==='accounts'&&!id&&segments.length===1){
        keys(input,['email','description','password','quotaGiB','reason']);if(typeof input.email!=='string'||!/^[a-zA-Z0-9.!#$%&'*+\-/=?^_`{|}~]+@[^@\s]+$/.test(input.email)||input.email.length>254)throw failure(400,'전체 이메일 주소를 입력하십시오.');
        const split=input.email.lastIndexOf('@'),name=input.email.slice(0,split),dname=domainName(input.email.slice(split+1).toLowerCase());
        const d=(await list('x:Domain',['id','name','isEnabled'])).find(x=>x.name===dname&&x.isEnabled);if(!d)throw failure(400,'사용 중인 도메인을 선택하십시오.');
        const secret=password(input.password),bytes=quota(input.quotaGiB);
        if((await list('x:Account',['id','emailAddress'])).some(x=>x.emailAddress?.toLowerCase()===input.email.toLowerCase()))throw failure(409,'이미 등록된 메일 계정입니다. 목록을 새로 확인하십시오.');
        result=await call('x:Account/set',{create:{account:{'@type':'User',name,domainId:d.id,description:text(input.description),roles:{'@type':'User'},quotas:{maxDiskQuota:bytes},credentials:{'0':{'@type':'Password',secret}}}}});target=result.created?.account?.id;
      }else if(section==='accounts'&&id&&!action&&segments.length===2){
        keys(input,['description','quotaGiB','enabled','reason']);const a=await one('x:Account',ACCOUNT_PROPS,id);if(!managed(a))throw failure(403,'관리자·서비스 계정은 이 화면에서 변경하지 않습니다.');if(typeof input.enabled!=='boolean')throw failure(400,'로그인 사용 여부를 선택하십시오.');
        const disabled={...(a.permissions?.disabledPermissions||{})};if(input.enabled)delete disabled.authenticate;else disabled.authenticate=true;
        await call('x:Account/set',{update:{[id]:{description:text(input.description),quotas:{...a.quotas,maxDiskQuota:quota(input.quotaGiB)},permissions:{'@type':'Merge',enabledPermissions:{...(a.permissions?.enabledPermissions||{})},disabledPermissions:disabled}}}});
        await call('x:Action/set',{create:{refresh:{'@type':'InvalidateCaches'}}});
      }else if(section==='accounts'&&id&&action==='password'&&segments.length===3){
        keys(input,['password','reason']);const a=await one('x:Account',ACCOUNT_PROPS,id);if(!managed(a))throw failure(403,'관리자·서비스 계정은 이 화면에서 변경하지 않습니다.');
        await call('x:Account/set',{update:{[id]:{credentials:{'0':{'@type':'Password',secret:password(input.password)}}}}});await call('x:Action/set',{create:{refresh:{'@type':'InvalidateCaches'}}});
      }else if(section==='queue'&&id&&['retry','cancel'].includes(action)&&segments.length===3){
        keys(input,['reason']);await one('x:QueuedMessage',QUEUE_PROPS,id);
        if(action==='retry')await call('x:QueuedMessage/set',{update:{[id]:{nextRetry:new Date().toISOString()}}});else await call('x:QueuedMessage/set',{destroy:[id]});
      }else throw failure(404,'지원하지 않는 메일 관리 경로입니다.');
      if(!ID.test(target||''))throw failure(502,'메일 서버의 변경 결과를 확인하지 못했습니다. 목록을 새로 확인하십시오.');
      await audit(actor,{action:'stalwart.'+section+'.'+(action||(id?'update':'create')),target,requestId,reason:text(input.reason,300)});
      return send(200,{ok:true,id:target,requestId});
    }catch(e){return send([400,401,403,404,405,409,413,503].includes(e?.code)?e.code:502,{error:e?.code===401?'로그인이 필요합니다.':e?.code===403?'콘솔 관리자 권한과 다중 인증을 확인하십시오.':e?.code?text(e.message,400):'메일 관리 요청을 처리하지 못했습니다. 결과를 새로 확인하십시오.'});}
    finally{if(writing)writeBusy=false;}
  }};
}
module.exports={BASE,createStalwartClient,createBrokerClient,createStalwartApi,managed,account,domain,queued,operational};
