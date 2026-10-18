import {Component,ChangeDetectionStrategy,inject,signal,effect,untracked,OnDestroy} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {CdkTrapFocus} from '@angular/cdk/a11y';
import {ActivatedRoute,Router,RouterLink} from '@angular/router';
import {HttpService} from '../core/http.service';
import {AuthService} from '../core/auth.service';
import {PerspectiveService} from '../core/perspective.service';

export interface MailDomain {id:string;name:string;description:string;enabled:boolean;createdAt:string|null;dnsZoneFile:string}
export interface MailAccount {id:string;email:string;description:string;domainId:string;quotaBytes:number|null;usedBytes:number|null;enabled:boolean;managed:boolean}
export interface MailQueue {id:string;from:string;size:number|null;createdAt:string|null;nextRetry:string|null;recipients:{email:string;retryCount:number;nextRetry:string|null;status:string;detail:string}[]}
interface MailStatus {connected:boolean;checkedAt:string;hostname:string;version:string|null;mailboxes:number;queue:number;domains:MailDomain[];certificates:{names:string[];expiresAt:string|null}[];storage:{provider:string;blobBucket:string;backupBucket:string};operations:null|{checkedAt:string;outbound25:{reachable:boolean;targets:{host:string;connected:boolean}[]};backup:null|{timestamp:string;bytes:number;downloadHashVerified:boolean;decryptHashVerified:boolean}}}

@Component({selector:'os-stalwart-page',imports:[RouterLink,FormsModule,CdkTrapFocus],templateUrl:'./stalwart-page.html',styleUrl:'./stalwart-page.scss',changeDetection:ChangeDetectionStrategy.OnPush})
export class StalwartPage implements OnDestroy {
  private readonly route=inject(ActivatedRoute);private readonly router=inject(Router);private readonly http=inject(HttpService);private readonly auth=inject(AuthService);private readonly perspective=inject(PerspectiveService);
  readonly section=signal('');readonly id=signal('');readonly search=signal('');readonly loading=signal(false);readonly writing=signal(false);readonly error=signal('');readonly notice=signal('');
  readonly status=signal<MailStatus|null>(null);readonly domains=signal<MailDomain[]>([]);readonly accounts=signal<MailAccount[]>([]);readonly queue=signal<MailQueue[]>([]);
  readonly currentDomain=signal<MailDomain|null>(null);readonly currentAccount=signal<MailAccount|null>(null);readonly currentQueue=signal<MailQueue|null>(null);
  readonly pending=signal<{path:string;body:Record<string,unknown>;label:string;target:string;destination:string}|null>(null);
  domainDraft={name:'',description:'',enabled:true};accountDraft={email:'',description:'',quotaGiB:5,enabled:true,password:''};passwordDraft='';reason='';
  private controller:AbortController|null=null;private epoch=0;private disposed=false;
  private readonly subscription=this.route.paramMap.subscribe(p=>{this.section.set(p.get('section')==='overview'?'':p.get('section')||'');this.id.set(p.get('id')||'');});
  constructor(){effect(()=>{const subject=this.auth.subject(),ready=this.auth.authorizationReady(),valid=this.auth.hasValidToken(),admin=this.perspective.isAdmin();this.auth.tokenExp();this.section();this.id();untracked(()=>{this.cancel();this.clear();if(ready&&subject&&valid&&admin)void this.load();});});}
  private clear(){this.status.set(null);this.domains.set([]);this.accounts.set([]);this.queue.set([]);this.currentDomain.set(null);this.currentAccount.set(null);this.currentQueue.set(null);this.pending.set(null);this.error.set('');this.notice.set('');this.domainDraft={name:'',description:'',enabled:true};this.accountDraft={email:'',description:'',quotaGiB:5,enabled:true,password:''};this.passwordDraft='';this.reason='';}
  private cancel(){this.epoch++;this.controller?.abort();this.controller=null;this.loading.set(false);this.writing.set(false);}
  private async json<T>(path:string,init:RequestInit={}):Promise<T>{const r=await this.http.request('/api/platform/mail'+path,init,30000);if(!r.ok){let e='메일 관리 요청을 처리하지 못했습니다.';try{e=(await r.json()).error||e;}catch{}throw new Error(e);}return r.json();}
  async load(){
    if(this.disposed||!this.auth.hasValidToken()||!this.perspective.isAdmin())return;
    this.cancel();const epoch=this.epoch,subject=this.auth.subject(),section=this.section(),id=this.id();this.controller=new AbortController();const signal=this.controller.signal;
    const active=()=>!this.disposed&&!signal.aborted&&this.epoch===epoch&&this.auth.subject()===subject&&this.auth.hasValidToken()&&this.perspective.isAdmin();this.loading.set(true);this.error.set('');
    this.status.set(null);this.domains.set([]);this.accounts.set([]);this.queue.set([]);this.currentDomain.set(null);this.currentAccount.set(null);this.currentQueue.set(null);
    try{
      if(!section){const data=await this.json<MailStatus>('/status',{signal});if(active())this.status.set(data);}
      else if(section==='domains'){
        const data=await this.json<{items:MailDomain[]}>('/domains',{signal});if(!active())return;this.domains.set(data.items);
        if(id&&id!=='new'){const item=data.items.find(x=>x.id===id);if(!item)throw Error('도메인을 찾지 못했습니다.');this.currentDomain.set(item);this.domainDraft={name:item.name,description:item.description,enabled:item.enabled};}
      }else if(section==='accounts'){
        const [data,domains]=await Promise.all([this.json<{items:MailAccount[]}>('/accounts',{signal}),this.json<{items:MailDomain[]}>('/domains',{signal})]);if(!active())return;this.accounts.set(data.items);this.domains.set(domains.items);
        if(id&&id!=='new'){const item=data.items.find(x=>x.id===id);if(!item)throw Error('메일 계정을 찾지 못했습니다.');this.currentAccount.set(item);this.accountDraft={email:item.email,description:item.description,quotaGiB:Math.max(1,Math.round((item.quotaBytes||5368709120)/1073741824)),enabled:item.enabled,password:''};}
      }else if(section==='queue'){
        const data=await this.json<{items:MailQueue[]}>('/queue',{signal});if(!active())return;this.queue.set(data.items);if(id){const item=data.items.find(x=>x.id===id);if(!item)throw Error('대기열에서 처리됐거나 존재하지 않는 메일입니다.');this.currentQueue.set(item);}
      }else throw Error('지원하지 않는 메일 관리 화면입니다.');
    }catch(e){if(active())this.error.set(e instanceof Error?e.message:'메일 관리 상태를 조회하지 못했습니다.');}finally{if(active())this.loading.set(false);}
  }
  title(){return ({domains:'도메인',accounts:'메일 계정',queue:'발송 대기열'} as Record<string,string>)[this.section()]||'운영 개요';}
  filtered<T>(rows:T[]):T[]{const q=this.search().trim().toLocaleLowerCase();return rows.filter(x=>!q||JSON.stringify(x).toLocaleLowerCase().includes(q));}
  bytes(value:number|null|undefined){if(value===null||value===undefined)return '확인 안 됨';if(value<1024)return value+' B';if(value<1048576)return (value/1024).toFixed(1)+' KiB';if(value<1073741824)return (value/1048576).toFixed(1)+' MiB';return (value/1073741824).toFixed(1)+' GiB';}
  date(value:string|null|undefined){return value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}):'—';}
  operationStale(){const value=this.status()?.operations?.checkedAt;return !value||Date.now()-Date.parse(value)>900000;}
  planDomain(){const creating=this.id()==='new',d=this.currentDomain();if(!creating&&!d)return;this.pending.set({path:'/domains'+(creating?'':'/'+d!.id),body:creating?{name:this.domainDraft.name.trim().toLowerCase(),description:this.domainDraft.description}:{description:this.domainDraft.description,enabled:this.domainDraft.enabled},label:creating?'도메인 등록':'도메인 설정 저장',target:creating?this.domainDraft.name:d!.name,destination:'/mail/domains'});this.reason='';}
  planAccount(){const creating=this.id()==='new',a=this.currentAccount();if(!creating&&!a?.managed)return;this.pending.set({path:'/accounts'+(creating?'':'/'+a!.id),body:creating?{email:this.accountDraft.email.trim(),description:this.accountDraft.description,password:this.accountDraft.password,quotaGiB:this.accountDraft.quotaGiB}:{description:this.accountDraft.description,quotaGiB:this.accountDraft.quotaGiB,enabled:this.accountDraft.enabled},label:creating?'메일 계정 만들기':'메일 계정 설정 저장',target:creating?this.accountDraft.email:a!.email,destination:'/mail/accounts'});this.reason='';}
  planPassword(){const a=this.currentAccount();if(!a?.managed)return;this.pending.set({path:'/accounts/'+a.id+'/password',body:{password:this.passwordDraft},label:'비밀번호 재설정 (기존 인증 수단 교체)',target:a.email,destination:'/mail/accounts/'+a.id});this.reason='';}
  planQueue(item:MailQueue,action:'retry'|'cancel'){this.pending.set({path:'/queue/'+item.id+'/'+action,body:{},label:action==='retry'?'현재 메일의 배달 다시 시도':'대기 메일 발송 취소',target:item.from+' → '+item.recipients.map(r=>r.email).join(', '),destination:'/mail/queue'});this.reason='';}
  closeConfirmation(){if(!this.writing()){this.pending.set(null);this.reason='';}}
  async confirm(){
    const pending=this.pending();if(!pending||this.writing()||this.reason.trim().length<5)return;
    const subject=this.auth.subject(),epoch=this.epoch;this.writing.set(true);this.error.set('');
    try{
      await this.json(pending.path,{method:'POST',headers:{'Content-Type':'application/json','X-OS-Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({...pending.body,reason:this.reason.trim()}),signal:this.controller?.signal});
      if(this.disposed||epoch!==this.epoch||subject!==this.auth.subject()||!this.auth.hasValidToken())return;
      this.pending.set(null);this.accountDraft.password='';this.passwordDraft='';this.reason='';
      if(this.router.url===pending.destination){await this.load();this.notice.set('메일 서버에 변경을 적용했습니다.');}else await this.router.navigateByUrl(pending.destination);
    }catch(e){if(!this.disposed&&epoch===this.epoch&&subject===this.auth.subject()){this.error.set(e instanceof Error?e.message:'변경 결과를 확인하지 못했습니다. 목록을 새로 확인하십시오.');this.pending.set(null);this.accountDraft.password='';this.passwordDraft='';}}
    finally{if(epoch===this.epoch)this.writing.set(false);}
  }
  ngOnDestroy(){this.disposed=true;this.cancel();this.clear();this.subscription.unsubscribe();}
}
