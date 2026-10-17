import { Component, ChangeDetectionStrategy, computed, effect, inject, signal, untracked, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { combineLatest } from 'rxjs';
import { ArgoSettingsService } from '../core/argocd-settings.service';
import { AuthService } from '../core/auth.service';
import { PerspectiveService } from '../core/perspective.service';
import { ARGO_SETTING_SECTIONS, ARGO_PREFERENCES_KEY, ArgoSettingSection, ArgoTheme, SettingItem, argoTheme, mergeArgoTheme } from './argocd-settings-model';

@Component({selector:'os-argocd-settings',imports:[RouterLink,FormsModule],templateUrl:'./argocd-settings-page.html',styleUrl:'./argocd-settings-page.scss',changeDetection:ChangeDetectionStrategy.OnPush})
export class ArgoCdSettingsPage implements OnDestroy {
  private readonly route=inject(ActivatedRoute);
  private readonly router=inject(Router);
  private readonly api=inject(ArgoSettingsService);
  private readonly auth=inject(AuthService);
  private readonly perspective=inject(PerspectiveService);
  readonly sections=ARGO_SETTING_SECTIONS;
  readonly section=signal(''); readonly itemId=signal(''); readonly search=signal('');
  readonly definition=computed(()=>this.sections.find(s=>s.id===this.section()));
  readonly items=signal<SettingItem[]>([]); readonly item=signal<SettingItem|null>(null);
  readonly counts=signal<Record<string,{count:number|null;error:string}>>({});
  readonly filtered=computed(()=>{const q=this.search().trim().toLocaleLowerCase();return this.items().filter(x=>!q||[x.name,x.subtitle,x.status,x.project].join(' ').toLocaleLowerCase().includes(q));});
  readonly busy=signal(false);readonly error=signal('');readonly checkedAt=signal('');
  readonly theme=signal<ArgoTheme>('auto');readonly themeDraft=signal<ArgoTheme>('auto');readonly preferenceError=signal('');readonly preferenceMessage=signal('');
  readonly originalUrl=computed(()=>'/argocd/original/settings'+(this.definition()?'/'+this.section():'')+(['projects','clusters','accounts'].includes(this.section())&&this.itemId()?'/'+encodeURIComponent(this.itemId()):''));
  private controller:AbortController|null=null; private epoch=0;private disposed=false;
  private readonly subscription=combineLatest([this.route.paramMap,this.route.queryParamMap]).subscribe(([p,q])=>{this.section.set(p.get('section')||'');this.itemId.set(p.get('id')||'');this.search.set(q.get('q')||'');});
  private readonly onStorage=(event:StorageEvent)=>{if(event.key===ARGO_PREFERENCES_KEY||event.key===null)this.readTheme();};
  constructor(){
    this.readTheme();window.addEventListener('storage',this.onStorage);
    effect(()=>{const subject=this.auth.subject(),valid=this.auth.hasValidToken(),ready=this.auth.authorizationReady(),admin=this.perspective.isAdmin();this.auth.tokenExp();this.section();this.itemId();
      untracked(()=>{this.cancel();this.items.set([]);this.item.set(null);this.counts.set({});this.error.set('');this.checkedAt.set('');
        if(ready&&subject&&valid&&admin)void this.load();});});
  }
  private cancel(){this.epoch++;this.controller?.abort();this.controller=null;this.busy.set(false);}
  async load(){
    if(this.disposed||!this.auth.hasValidToken()||!this.perspective.isAdmin())return;
    this.cancel();const sequence=this.epoch,subject=this.auth.subject(),section=this.section(),id=this.itemId();
    const controller=new AbortController();this.controller=controller;
    const current=()=>!this.disposed&&!controller.signal.aborted&&this.epoch===sequence&&this.auth.subject()===subject&&this.auth.hasValidToken()&&this.perspective.isAdmin();
    this.busy.set(true);this.error.set('');this.items.set([]);this.item.set(null);this.checkedAt.set('');this.counts.set({});
    try {
      if(section&&!this.definition())throw Error('지원하지 않는 설정 주소입니다.');
      if(section==='appearance'){if(id)throw Error('화면 테마의 세부 주소가 올바르지 않습니다.');this.readTheme();return;}
      await this.api.connect(controller.signal);if(!current())return;
      if(!section){
        const results=await Promise.all(this.sections.map(async s=>{if(s.id==='appearance')return [s.id,{count:null,error:''}] as const;try {return [s.id,{count:(await this.api.section(s.id,controller.signal)).length,error:''}] as const;}catch(e){return [s.id,{count:null,error:this.describe(e)}] as const;}}));
        if(current())this.counts.set(Object.fromEntries(results));
      }else if(id){const item=await this.api.detail(section as ArgoSettingSection,id,controller.signal);if(current())this.item.set(item);}
      else {const rows=await this.api.section(section as ArgoSettingSection,controller.signal);if(current())this.items.set(rows);}
      if(current())this.checkedAt.set(new Date().toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}));
    }catch(e){if(current())this.error.set(this.describe(e));}
    finally{if(current())this.busy.set(false);}
  }
  setSearch(value:string){this.search.set(value);void this.router.navigate([],{relativeTo:this.route,queryParams:{q:value||null},queryParamsHandling:'merge',replaceUrl:true});}
  detailLink(item:SettingItem):string[]{return ['/argocd/settings',this.section(),item.id];}
  statusLabel(value:string):string {return ({Successful:'연결 정상',Failed:'연결 실패',Unknown:'확인 안 됨',Connecting:'연결 중'} as Record<string,string>)[value]||value;}
  isFailure(value:string){return ['Failed','Error','Degraded'].includes(value);}
  private describe(e:unknown):string{return e instanceof Error?e.message:'설정을 조회하지 못했습니다.';}
  private readTheme(){try{const value=argoTheme(localStorage.getItem(ARGO_PREFERENCES_KEY));this.theme.set(value);this.themeDraft.set(value);this.preferenceError.set('');}catch{this.preferenceError.set('브라우저 화면 설정을 읽지 못했습니다. 저장소 사용 권한을 확인하십시오.');}}
  saveTheme(){
    if(!this.auth.hasValidToken()||!this.perspective.isAdmin())return;
    this.preferenceMessage.set('');this.preferenceError.set('');
    try{localStorage.setItem(ARGO_PREFERENCES_KEY,mergeArgoTheme(localStorage.getItem(ARGO_PREFERENCES_KEY),this.themeDraft()));this.theme.set(this.themeDraft());this.preferenceMessage.set('화면 테마를 저장했습니다. 원본 관리 화면을 열면 같은 값이 적용됩니다.');}
    catch{this.preferenceError.set('테마를 저장하지 못했습니다. 기존 화면 설정은 덮어쓰지 않았습니다.');}
  }
  ngOnDestroy(){this.disposed=true;this.cancel();this.subscription.unsubscribe();window.removeEventListener('storage',this.onStorage);}
}
