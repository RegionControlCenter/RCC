import { Injectable, inject } from '@angular/core';
import { HttpService } from './http.service';
import { AuthService } from './auth.service';
import { ARGO_SETTING_SECTIONS, ArgoSettingSection, SettingItem, record, settingItems } from '../pages/argocd-settings-model';

const BRIDGE='/api/platform/argocd/console';
@Injectable({providedIn:'root'})
export class ArgoSettingsService {
  private readonly http=inject(HttpService);
  private readonly auth=inject(AuthService);
  // Existing authenticated read bridge. No original frontend, new credential, API
  // authority, copied database or arbitrary proxy is introduced by native pages.
  async connect(signal:AbortSignal):Promise<void> {
    const subject=this.auth.subject();
    if(!subject||!this.auth.hasValidToken())throw Error('현재 로그인을 확인하십시오.');
    await this.json('/api/platform/argocd/console-session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'read'}),signal});
    if(signal.aborted||subject!==this.auth.subject())throw new DOMException('조회가 취소됐습니다.','AbortError');
  }
  private async json(path:string,init:RequestInit):Promise<unknown> {
    const response=await this.http.request(path,init);
    if(!response.ok){const msg=response.status===401?'로그인 또는 설정 연결이 만료됐습니다.':response.status===403?'이 설정을 조회할 권한이 없습니다.':response.status===404?'설정 대상을 찾지 못했습니다.':'설정 조회에 실패했습니다.';throw Error(msg+' ('+response.status+')');}
    return response.json();
  }
  async section(section:ArgoSettingSection,signal:AbortSignal):Promise<SettingItem[]> {
    const definition=ARGO_SETTING_SECTIONS.find(s=>s.id===section);if(!definition)throw Error('지원하지 않는 설정 영역입니다.');
    const rows=await Promise.all(definition.paths.map(async path=>settingItems(section,await this.json(BRIDGE+'/api/v1/'+path,{signal}),path==='repocreds')));
    return rows.flat();
  }
  async detail(section:ArgoSettingSection,id:string,signal:AbortSignal):Promise<SettingItem> {
    // Resolve opaque names/URLs only inside the authorized collection.
    const found=(await this.section(section,signal)).find(x=>x.id===id);if(!found)throw Error('설정 대상을 찾지 못했습니다. (404)');
    if(section==='projects'||section==='accounts'){
      const path=section==='accounts'?'account':'projects';
      const data=await this.json(BRIDGE+'/api/v1/'+path+'/'+encodeURIComponent(id),{signal});
      const item=settingItems(section,{items:[data]})[0];if(!item||item.id!==id)throw Error('설정 대상이 변경됐습니다. 다시 조회하십시오.');
      if(section==='accounts'){
        const tokens=record(data)['tokens'];if(Array.isArray(tokens))item.groups.push({title:'발급 정보',fields:tokens.map(x=>{const t=record(x);return{label:typeof t['id']==='string'?t['id']:'발급 항목',value:'발급: '+String(t['iat']??'—')+' · 만료: '+String(t['exp']??'—')};})});
      }
      return item;
    }
    return found;
  }
}
