import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ClarityModule } from '@clr/angular';
import { AgentService, AgentRoutingView, AgentRoutePolicySpec } from '../core/agent.service';
import { AuthStepUpService } from '../core/auth-step-up.service';
import { AuthService } from '../core/auth.service';
import { OsPageHeader } from '../os/os-page-header';

@Component({
  selector: 'os-agent-routing',
  imports: [FormsModule, ClarityModule, OsPageHeader],
  template: `
    <os-page-header title="판단 · 업무 경로" tag="폴 (Pol)"><p>Jev가 평가할 선택지·기준과 실제 수행 경로를 관리합니다. 판단은 실행 승인이 아닙니다.</p></os-page-header>
    @if (notice()) { <clr-alert [clrAlertType]="error() ? 'danger' : 'info'" [clrAlertClosable]="true" (clrAlertClosedChange)="notice.set('')"><clr-alert-item>{{ notice() }}</clr-alert-item></clr-alert> }
    @if (view(); as v) {
      @if (!v.installed) { <p>라우팅 저장 구조가 아직 설치되지 않았습니다. 운영 설정은 변경하지 않았습니다.</p> }
      @else {
        <section class="routing-card">
          <h3>운영 적용</h3><p>현재: <strong>{{ modeLabel(v.config?.mode || 'off') }}</strong> · 설정 변경 번호 {{ v.config?.revision || 0 }}</p>
          <p>{{ v.judgmentConfigured ? '판단 용도 모델 연결됨' : '판단 용도 모델을 먼저 연결하십시오.' }}</p>
          <form clrForm clrLayout="vertical" (ngSubmit)="activate()">
            <clr-select-container><label>사용할 정책</label><select clrSelect name="version" [(ngModel)]="versionId"><option value="">정책 선택</option>@for (p of v.versions; track p.id) { <option [value]="p.id">{{ p.spec.title }} · {{ p.id.slice(0,8) }}</option> }</select></clr-select-container>
            <clr-select-container><label>적용 모드</label><select clrSelect name="mode" [(ngModel)]="mode">@for (m of v.modes; track m) { <option [value]="m">{{ modeLabel(m) }}</option> }</select></clr-select-container>
            <clr-select-container><label>적용 대상</label><select clrSelect name="scope" [(ngModel)]="scope"><option value="me">현재 사용자 게이트웨이</option><option value="all">전체 사용자 게이트웨이</option></select></clr-select-container>
            <p>비교 검증은 기존 수행을 바꾸지 않습니다. 읽기·변경안 적용은 해당 업무의 직접 호출을 서버에서 제한합니다. 시스템 에이전트는 기존 읽기 전용 경로를 유지합니다.</p>
            <button class="btn btn-outline" type="button" [disabled]="busy() || !versionId || !v.judgmentConfigured" (click)="verify()">선택 정책 · 실제 판단 검증</button>
            @if (v.config?.validations?.[versionId]; as proof) { <p>검증 {{ proof.passedCases }}/{{ proof.cases }} · {{ proof.actualModel || '모델 미확인' }} · {{ proof.passed ? '통과' : '미통과' }}</p> }
            <button class="btn btn-primary" type="submit" [disabled]="busy() || mode !== 'off' && (!versionId || !v.judgmentConfigured) || mode.startsWith('enforce') && !v.config?.validations?.[versionId]?.passed">적용 모드 저장</button>
          </form>
        </section>
        <section class="routing-card"><h3>업무 정책 버전</h3><p>수정은 새 버전으로 저장합니다. 저장만으로 운영에 적용하지 않습니다.</p><button class="btn btn-outline" (click)="edit()" [disabled]="busy()">정책 추가</button>
          @for (p of v.versions; track p.id) {
            <article class="routing-version"><strong>{{ p.spec.title }}</strong> <span>{{ p.id.slice(0,8) }}</span><button class="btn btn-sm btn-link" (click)="edit(p.spec)" [disabled]="busy()">새 버전으로 수정</button>
              <ul>@for (r of p.spec.routes; track r.id) { <li><strong>{{ r.label }}</strong> — {{ r.criterion }}</li> }</ul>
              <p>선택 결과 유효 시간 {{ p.spec.ttlSeconds }}초 · {{ p.spec.minConfidence === null ? '신뢰도 임계값 없음' : 'Jev 신뢰도 기준 ' + p.spec.minConfidence }}</p>
            </article>
          } @empty { <p>저장한 정책이 없습니다. 기본 업무 정책으로 새 버전을 등록할 수 있습니다.</p> }
        </section>
      }
    } @else { <p>{{ busy() ? '정책을 확인하고 있습니다.' : '정책을 불러오지 못했습니다.' }}</p><button class="btn btn-outline" (click)="load()">다시 확인</button> }
    <clr-modal [clrModalOpen]="dialog()" (clrModalOpenChange)="!$event && !busy() && dialog.set(false)" [clrModalClosable]="!busy()" [clrModalSize]="'lg'">
      <h3 class="modal-title">업무 정책 · 새 버전</h3><div class="modal-body">
        <form id="routing-policy-form" clrForm clrLayout="vertical" (ngSubmit)="save()">
          <clr-input-container><label>정책 이름</label><input clrInput name="title" [(ngModel)]="draft.title" maxlength="120" required></clr-input-container>
          <clr-textarea-container><label>공통 판단 기준</label><textarea clrTextarea name="instructions" [(ngModel)]="draft.instructions" maxlength="1800" rows="3" required></textarea></clr-textarea-container>
          @for (r of draft.routes; track r.id) { <div class="routing-criterion"><strong>{{ r.id }}</strong><clr-input-container><label>선택지 이름</label><input clrInput [name]="r.id + '-label'" [(ngModel)]="r.label" maxlength="80" required></clr-input-container><clr-textarea-container><label>선택 조건</label><textarea clrTextarea [name]="r.id + '-criterion'" [(ngModel)]="r.criterion" maxlength="1000" rows="3" required></textarea></clr-textarea-container></div> }
          <clr-input-container><label>결정 유효 시간(초)</label><input clrInput type="number" name="ttl" [(ngModel)]="draft.ttlSeconds" min="60" max="600" required></clr-input-container>
          <p>등록된 업무와 보류·추가 확인 후보만 사용합니다. 임의 명령이나 키를 입력하지 않습니다.</p>
        </form>
      </div><div class="modal-footer"><button class="btn btn-outline" [disabled]="busy()" (click)="dialog.set(false)">취소</button><button class="btn btn-primary" type="submit" form="routing-policy-form" [disabled]="busy()">{{ busy() ? '저장 중…' : '새 버전 저장' }}</button></div>
    </clr-modal>
  `,
  styles: [`:host{display:block}.routing-card{padding:1rem;margin:1rem 0;border:1px solid var(--os-hairline);border-radius:6px}.routing-version{padding:.8rem 0;border-top:1px solid var(--os-hairline)}.routing-criterion{padding:.7rem 0;border-top:1px solid var(--os-hairline)}p,li{font-size:.8rem;line-height:1.5}.routing-version span{color:var(--os-ink-muted)}`],
})
export class AgentRouting {
  private readonly agent = inject(AgentService);
  private readonly stepUp = inject(AuthStepUpService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  readonly view = signal<AgentRoutingView | null>(null);
  readonly busy = signal(false);
  readonly dialog = signal(false);
  readonly notice = signal('');
  readonly error = signal(false);
  mode = 'shadow'; scope: 'me' | 'all' = 'me'; versionId = '';
  draft: AgentRoutePolicySpec = { schema: 'r2d2.routing.policy/v1', title: '', instructions: '', routes: [], minConfidence: null, ttlSeconds: 300 };
  private disposed = false;
  private epoch = 0;
  constructor() {
    this.destroyRef.onDestroy(() => { this.disposed = true; this.epoch++; this.stepUp.cancel(this); });
    effect(() => { this.auth.subject(); untracked(() => { this.epoch++; this.stepUp.cancel(this); this.dialog.set(false); this.view.set(null); this.busy.set(false); this.notice.set(''); void this.load(); }); });
  }
  modeLabel(mode: string): string { return ({ off: '비활성', shadow: '비교 검증', enforce_read: '읽기 업무 적용', enforce_proposal: '변경안 준비까지 적용' } as Record<string,string>)[mode] || mode; }
  async load(): Promise<void> {
    const epoch = this.epoch;
    this.busy.set(true);
    try { const v = await this.agent.routing(); if (this.disposed || epoch !== this.epoch) return; this.view.set(v); this.versionId = v.config?.active_version_id || v.versions[0]?.id || ''; this.mode = v.config?.mode || 'off'; this.scope = v.config?.mode === 'off' || v.config?.user_ids.length ? 'me' : 'all'; }
    catch (e) { if (!this.disposed && epoch === this.epoch) { this.error.set(true); this.notice.set((e as Error).message); } }
    finally { if (!this.disposed && epoch === this.epoch) this.busy.set(false); }
  }
  edit(spec = this.view()?.draft): void { if (spec) { this.draft = structuredClone(spec); this.dialog.set(true); this.notice.set(''); } }
  async save(): Promise<void> {
    if (this.busy()) return; this.busy.set(true); this.error.set(false);
    const epoch = this.epoch, current = () => !this.disposed && epoch === this.epoch;
    const spec = structuredClone(this.draft);
    try {
      const version = await this.stepUp.withStepUp(() => this.agent.publishRouting(spec), '업무 정책 버전 저장', this, current);
      if (!current()) return; this.dialog.set(false); await this.load(); if (!current()) return; this.versionId = version.id; this.notice.set('새 정책 버전을 저장했습니다. 운영 적용은 별도로 선택하십시오.');
    } catch (e) { if (current()) { this.error.set(true); this.notice.set((e as Error).message); } }
    finally { if (current()) this.busy.set(false); }
  }
  async activate(): Promise<void> {
    const v = this.view(); if (!v?.config || this.busy()) return;
    this.busy.set(true); this.error.set(false);
    const epoch = this.epoch, current = () => !this.disposed && epoch === this.epoch;
    const body = { mode: this.mode, versionId: this.versionId || null, scope: this.scope, revision: v.config.revision };
    try { await this.stepUp.withStepUp(() => this.agent.activateRouting(body), '업무 경로 적용', this, current); if (!current()) return; await this.load(); if (current()) this.notice.set('선택한 정책·적용 모드를 저장했습니다.'); }
    catch (e) { if (current()) { this.error.set(true); this.notice.set((e as Error).message); } }
    finally { if (current()) this.busy.set(false); }
  }
  async verify(): Promise<void> {
    if (!this.versionId || this.busy()) return;
    const id=this.versionId;this.busy.set(true);this.error.set(false);
    const epoch = this.epoch, current = () => !this.disposed && epoch === this.epoch;
    try { const result=await this.stepUp.withStepUp(()=>this.agent.validateRouting(id),'정책의 실제 판단 검증',this,current);if(!current())return;await this.load();if(!current())return;this.versionId=id;this.notice.set(`실제 판단 사례 ${result.passedCases}/${result.cases} ${result.passed?'통과':'미통과'}. 검증만 수행했으며 운영 모드는 바꾸지 않았습니다.`); }
    catch(e){if(current()){this.error.set(true);this.notice.set((e as Error).message);}}
    finally{if(current())this.busy.set(false);}
  }
}
