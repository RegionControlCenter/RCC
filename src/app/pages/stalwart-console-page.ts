import {ChangeDetectionStrategy,Component,ElementRef,OnDestroy,ViewChild,effect,inject,signal,untracked} from '@angular/core';
import {DomSanitizer,SafeResourceUrl} from '@angular/platform-browser';
import {ActivatedRoute,Router,RouterLink} from '@angular/router';
import {AuthService} from '../core/auth.service';
import {PerspectiveService} from '../core/perspective.service';
import {AuthStepUpService} from '../core/auth-step-up.service';

@Component({selector:'os-stalwart-console',imports:[RouterLink],changeDetection:ChangeDetectionStrategy.OnPush,
  template:`<section class="console-workspace"><div class="workspace-heading"><div class="brand"><img src="/logos/products/stalwart.svg" alt="" aria-hidden="true" width="64" height="64"/><div><p>PolyON Mail</p><h1>Stalwart 메일 관리</h1></div></div><a class="btn btn-outline" href="https://webmail.cmars.kr/" target="_blank" rel="noopener noreferrer">웹메일 열기</a></div>
  <nav aria-label="메일 관리 영역"><a routerLink="/mail" aria-current="page" class="active">전체 관리</a><a routerLink="/mail/overview">운영 요약</a><a routerLink="/mail/domains">빠른 도메인 관리</a><a routerLink="/mail/accounts">빠른 계정 관리</a><a routerLink="/mail/queue">빠른 대기열 관리</a></nav>
  @if(error()){<div class="error" role="alert">{{error()}} <button class="btn btn-sm btn-outline" (click)="reconnect()">다시 연결</button></div>}
  @if(!connected()){<p class="connection-state" role="status">전체 관리 연결을 확인하고 있습니다.</p>}
  <iframe #consoleFrame [src]="source()" title="Stalwart 전체 관리" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-top-navigation-by-user-activation" allow="clipboard-write; fullscreen" referrerpolicy="same-origin"></iframe></section>`,
  styles:[`:host{display:block;min-width:0;height:100%}.console-workspace{display:flex;flex-direction:column;min-height:650px;height:calc(100dvh - var(--os-header-height,3rem));background:#fff}.workspace-heading{display:flex;justify-content:space-between;gap:16px;align-items:center;padding:16px 24px}.brand{display:flex;gap:14px;align-items:center}.brand img{width:64px;height:64px;object-fit:contain;flex:none}.brand p{margin:0 0 3px;color:#5366c7;font-size:11px;letter-spacing:.08em}.brand h1{margin:0;font-size:23px;font-weight:650}.workspace-heading .btn{margin:0}nav{display:flex;flex-wrap:wrap;gap:22px;border-bottom:1px solid #dce3ec;padding:0 24px}nav a{padding:12px 0;color:#526378;text-decoration:none;border-bottom:3px solid transparent}nav .active{color:#435ac4;border-color:#5367d4;font-weight:600}iframe{border:0;width:100%;flex:1;min-height:480px;background:#fff}.connection-state{margin:0;padding:10px 24px;font-size:13px;color:#5a6d83}.error{padding:12px 24px;background:#fff0ee;color:#9d3229;font-size:13px}.error .btn{margin:0 0 0 12px}@media(max-width:650px){.workspace-heading{padding:14px 16px}.brand{gap:9px}.brand h1{font-size:19px}.brand img{width:48px;height:48px}nav{padding:0 16px;gap:16px;font-size:12px}.console-workspace{height:calc(100dvh - var(--os-header-height,3rem));min-height:650px}}`],
})
export class StalwartConsolePage implements OnDestroy {
  private readonly stepUp=inject(AuthStepUpService);private readonly auth=inject(AuthService);private readonly perspective=inject(PerspectiveService);private readonly sanitizer=inject(DomSanitizer);private readonly route=inject(ActivatedRoute);private readonly router=inject(Router);
  @ViewChild('consoleFrame') frame?:ElementRef<HTMLIFrameElement>;
  readonly connected=signal(false);readonly error=signal('');readonly source=signal<SafeResourceUrl>(this.sanitizer.bypassSecurityTrustResourceUrl('/stalwart-console/'));
  private challenge='';private childPath='/';private subject='';private disposed=false;
  private readonly subscription=this.route.queryParamMap.subscribe(params=>{const path=this.safePath(params.get('path')||'/');if(!path){this.error.set('올바르지 않은 메일 관리 주소입니다.');return;}if(path===this.childPath)return;this.childPath=path;if(this.challenge)this.send({type:'polyon.stalwart.navigate',path});else this.source.set(this.sanitizer.bypassSecurityTrustResourceUrl('/stalwart-console'+path));});
  constructor(){window.addEventListener('message',this.message);effect(()=>{this.auth.subject();this.auth.tokenExp();this.auth.assurance();this.auth.authorizationReady();this.perspective.isAdmin();untracked(()=>this.authenticate());});}
  private safePath(value:string):string|null{if(value.length>8192||!value.startsWith('/')||value.startsWith('//')||/[\x00-\x20\\]/.test(value))return null;try{const u=new URL('/stalwart-console'+value,location.origin);if(!u.pathname.startsWith('/stalwart-console/'))return null;for(const k of u.searchParams.keys())if(/^(token|password|secret|code)$/i.test(k))return null;return u.pathname.slice('/stalwart-console'.length)+u.search+u.hash;}catch{return null;}}
  private send(data:Record<string,unknown>){if(!this.disposed)this.frame?.nativeElement.contentWindow?.postMessage({...data,challenge:this.challenge},location.origin);}
  private authenticate(){
    if(!this.challenge||this.disposed)return;
    if(!this.auth.hasValidToken()){this.send({type:'polyon.stalwart.clear'});this.connected.set(false);return;}
    if(this.subject&&this.subject!==this.auth.subject()){this.send({type:'polyon.stalwart.clear'});this.reconnect();return;}
    // Refresh and MFA temporarily clear client role signals while the same
    // identity is rechecked by the server. Do not destroy an unsaved form then.
    // No new token is bridged until authorization finishes; every API request
    // remains server-authorized independently of this presentation state.
    if(!this.auth.authorizationReady())return;
    if(!this.perspective.isAdmin()){this.send({type:'polyon.stalwart.clear'});this.connected.set(false);return;}
    this.subject=this.auth.subject();this.send({type:'polyon.stalwart.auth',token:this.auth.token(),subject:this.auth.subject(),expiresAt:this.auth.tokenExp()});
  }
  private readonly message=(event:MessageEvent)=>{if(this.disposed||event.origin!==location.origin||event.source!==this.frame?.nativeElement.contentWindow)return;const data=event.data;if(!data||typeof data.challenge!=='string'||!/^[a-zA-Z0-9-]{20,100}$/.test(data.challenge))return;if(data.type==='polyon.stalwart.ready'){this.challenge=data.challenge;this.authenticate();return;}if(data.challenge!==this.challenge)return;if(data.type==='polyon.stalwart.location'){const path=this.safePath(data.path);if(!path)return;this.childPath=path;this.connected.set(true);this.error.set('');void this.router.navigate(['/mail/manage'],{queryParams:path==='/'?{}:{path},replaceUrl:true});}else if(data.type==='polyon.stalwart.disconnected'){this.connected.set(false);this.error.set('RCC 인증 연결을 확인하십시오. 변경 결과를 확인한 뒤 다시 연결할 수 있습니다.');}else if(data.type==='polyon.stalwart.mfa-required'){void this.stepUp.request('Stalwart 설정 변경',this,true).then(()=>{this.authenticate();this.error.set('추가 인증을 완료했습니다. 입력 내용을 확인하고 저장을 다시 선택하십시오.');}).catch(()=>{this.error.set('추가 인증을 취소했습니다. 변경은 적용하지 않았습니다.');});}else if(data.type==='polyon.stalwart.reconnect')this.reconnect();};
  reconnect(){if(!this.auth.hasValidToken()){void this.auth.reAuthenticate();return;}this.challenge='';this.subject='';this.connected.set(false);this.error.set('');const path=this.safePath(this.route.snapshot.queryParamMap.get('path')||'/')||'/';this.source.set(this.sanitizer.bypassSecurityTrustResourceUrl('/stalwart-console'+path));if(this.frame)this.frame.nativeElement.src='/stalwart-console'+path;this.childPath=path;}
  ngOnDestroy(){this.stepUp.cancel(this);this.send({type:'polyon.stalwart.clear'});this.disposed=true;window.removeEventListener('message',this.message);this.subscription.unsubscribe();this.challenge='';this.subject='';}
}
