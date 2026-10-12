import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { JsonPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../core/auth.service';
import { AgentChatStore, buildAskPrompt } from '../core/agent-chat.store';
import {
  AgentApiError,
  AgentAuditRow,
  AgentGatewayDetail,
  AgentGateways,
  AgentOverview,
  AgentKeyProfile,
  AgentModelPurpose,
  AgentModelRoutes,
  AgentProfileInput,
  AgentProfilePreset,
  AgentProposalRow,
  AgentService,
  AgentSessionSummary,
  AgentSkillsView,
  AgentSystemReport,
  AgentSystemView,
  AgentToolView,
  AgentUsage,
  AgentVersionView,
  safePullUrl,
} from '../core/agent.service';
import { OsPageHeader } from '../os/os-page-header';
import { OsOptionDropdown } from '../os/os-option-dropdown';

/** 1단 'AI 에이전트'(OpenClaw 관리) 하위 페이지. 라우트 data.section으로 선택한다. */
/** 쉼표·공백 구분 모델 id 목록. */
function splitIds(raw: string): string[] {
  return [...new Set(String(raw || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))];
}

export type OpenClawSection = 'overview' | 'llm' | 'gateways' | 'system' | 'skills' | 'activity' | 'retention' | 'version';

export const OPENCLAW_SECTIONS: ReadonlyArray<{ id: OpenClawSection; label: string; route: string; lead: string }> = [
  { id: 'overview', label: '개요', route: '/agent/overview', lead: 'RCC 내장 OpenClaw 에이전트의 구성·실행 상태를 한눈에 봅니다. 사용자 대화는 사용자별 게이트웨이로 격리되고, 변경은 Gitea 변경 통제 PR(사용자 승인)로만 제안됩니다.' },
  { id: 'llm', label: 'LLM · API 키', route: '/agent/llm', lead: '여러 키를 등록하고 기본 대화·코딩·임베딩·판단·보조 작업에 연결합니다. OpenClaw는 필요한 작업의 모델과 키를 사용하며, 화면에는 키 원문 대신 지문만 표시됩니다.' },
  { id: 'gateways', label: '게이트웨이(사용자별)', route: '/agent/gateways', lead: '사용자마다 하나씩 생성되는 OpenClaw 게이트웨이입니다. 사용자는 해시로만 표시하며 대화 내용은 관리자에게도 보이지 않습니다.' },
  { id: 'system', label: '시스템 에이전트', route: '/agent/system', lead: '상시 실행되는 rcc-system-agent가 읽기 전용 도구로 주기 점검을 하고 보고서를 남깁니다. 경고 이상이면 RCC 알림으로 표시됩니다. 변경 제안 권한은 없습니다.' },
  { id: 'skills', label: '스킬 · 도구', route: '/agent/skills', lead: '에이전트가 쓸 수 있는 rcc-ops MCP 도구와 저장소에서 버전 관리되는 RCC 운영 스킬을 허용 목록 안에서 켜고 끕니다.' },
  { id: 'activity', label: '세션 · 사용량 · 감사', route: '/agent/activity', lead: '대화 세션·토큰 사용량·변경 제안·감사 기록의 메타데이터입니다. 대화 제목과 내용은 본인만 볼 수 있습니다.' },
  { id: 'retention', label: '보존 정책', route: '/agent/retention', lead: '대화 보관 기간, 유휴 게이트웨이 축소 시간, 시스템 점검 보고서 보관 기간을 정합니다. 만료 데이터는 예약 작업이 삭제합니다.' },
  { id: 'version', label: '버전 · 상태', route: '/agent/version', lead: 'R2D2(22)의 관리 패키지·빌드, 실제 실행 엔진, 승인한 배포 대상과 업스트림 최신 안정 버전을 구분합니다.' },
];

type Notice = { type: 'success' | 'danger' | 'info' | 'warning'; text: string };
class StepUpCancelled extends Error {}
type StepUpPending = { subject: string; epoch: number; resolve: () => void; reject: (error: Error) => void };

/**
 * 1단 'AI 에이전트'(OpenClaw 관리) → RCC 관리 화면 (/agent/<section>).
 *
 * - 다른 관리 화면과 같은 페이지 템플릿: os-page-header → manage-status-rail → manage-toolbar → 섹션/데이터그리드.
 * - LLM API 키는 쓰기 전용(지문만 표시). 설정 변경은 console.agent.admin + AAL2.
 * - 다른 사용자의 대화 내용은 표시하지 않는다(세션 메타데이터만).
 * - 네이티브 OpenClaw Control UI는 별도 화면(OpenClaw 콘솔, admin-openclaw-console.ts)에서 인증 프록시로 연다. 이 화면들은 보조 관리 화면이다.
 */
@Component({
  selector: 'os-admin-agent',
  imports: [ClarityModule, FormsModule, JsonPipe, RouterLink, OsPageHeader, OsOptionDropdown],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="os-page openclaw-page">
      <os-page-header [title]="meta().label" tag="AI 에이전트">
        <p>{{ meta().lead }}</p>
      </os-page-header>

      @if (auth.assurance() !== 'aal2' && writes()) {
        <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">설정 변경에는 현재 세션의 추가 인증이 필요합니다.</span><button class="btn btn-sm btn-link" type="button" [disabled]="busy() || stepUpOpen()" (click)="authenticateNow()">추가 인증</button></clr-alert-item>
        </clr-alert>
      } @else if (writes()) {
        <div class="oc-auth-status"><span class="label label-success">추가 인증 완료</span><button class="btn btn-sm btn-link" type="button" [disabled]="busy() || stepUpOpen()" (click)="authenticateNow()">인증 갱신</button></div>
      }
      @if (!modelDialogOpen() && !stepUpOpen() && message(); as m) {
        <clr-alert [clrAlertType]="m.type" [clrAlertClosable]="true" (clrAlertClosedChange)="message.set(null)">
          <clr-alert-item><span class="alert-text">{{ m.text }}</span></clr-alert-item>
        </clr-alert>
      }
      @if (loadError(); as e) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item>
        </clr-alert>
      }

      @switch (section()) {
        @case ('overview') {
          @if (overview(); as o) {
            <section class="manage-status-rail" aria-label="OpenClaw 상태">
              <div><span>Agent plane</span><strong [class.ok]="o.configured" [class.danger]="!o.configured">{{ o.configured ? '구성됨' : '미구성' }}</strong><small>{{ o.namespace }}</small></div>
              <div><span>LLM</span><strong [class.ok]="o.state === 'ready'" [class.warn]="o.state !== 'ready'">{{ stateLabel(o.state) }}</strong><small>{{ o.policy.llm.provider || '공급자 미설정' }} · {{ o.policy.llm.model || '모델 미설정' }}</small></div>
              <div><span>게이트웨이</span><strong>{{ userRuntimes().filter(isRunning).length }} / {{ userRuntimes().length }}</strong><small>실행 중 / 사용자별</small></div>
              <div><span>시스템 에이전트</span><strong [class.ok]="sys()?.runtime?.state === 'ready'" [class.neutral]="!sys()?.enabled">{{ sys() ? (sys()!.enabled ? runtimeLabel(sys()!.runtime?.state) : '중지') : '—' }}</strong><small>{{ sys()?.enabled ? sys()!.intervalMinutes + '분 주기' : '주기 점검 꺼짐' }}</small></div>
              <div><span>MCP</span><strong [class.ok]="gw()?.mcp?.state === 'ready'" [class.danger]="gw() && gw()!.mcp.state !== 'ready'">{{ gw()?.mcp?.state || '—' }}</strong><small>rcc-ops-mcp (읽기 전용)</small></div>
              <div><span>보관</span><strong>{{ o.policy.defaultRetentionDays }}일</strong><small>최대 {{ o.policy.maxRetentionDays }}일</small></div>
            </section>
            <div class="manage-toolbar">
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><strong>현재 구성</strong><small>정책은 Supabase, 런타임은 Kubernetes에서 조회</small></span></div>
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><small>{{ loadedAt() ? '마지막 확인 ' + fmt(loadedAt()) : '조회 중' }}</small></span><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reload()">새로고침</button></div>
            </div>
            <div class="oc-grid">
              <section class="os-card">
                <div class="os-card-h">구성</div>
                <div class="oc-props">
                  <div><span>LLM 공급자 · 모델</span><strong>{{ o.policy.llm.provider || '—' }} · {{ o.policy.llm.model || '—' }}</strong><a routerLink="/agent/llm">변경</a></div>
                  <div><span>API 키</span><strong>{{ o.keys.configured ? '설정됨' : 'LLM 키 미설정' }}</strong><code class="oc-fp" [title]="o.keys.fingerprint || ''">{{ o.keys.fingerprint || '—' }}</code></div>
                  <div><span>허용 도구</span><strong>{{ o.policy.enabledTools.length }}개</strong><a routerLink="/agent/skills">스킬 · 도구</a></div>
                  <div><span>에이전트 사용</span><strong>{{ o.policy.enabled ? '사용' : '비활성' }}</strong><a routerLink="/agent/retention">보존 정책</a></div>
                  <div><span>쓰기 경로</span><strong>Gitea 변경 통제 PR (사용자 승인)</strong><a routerLink="/manage/change-control">변경 통제</a></div>
                  <div><span>Control UI</span><strong>RCC 콘솔(인증 프록시, 시스템 에이전트 편집 가능 · 잠긴 항목 제외)</strong><a routerLink="/agent/console">OpenClaw 콘솔</a></div>
                  <div><span>터미널 · 플러그인 · exec</span><strong>비활성</strong><span class="oc-muted">게이트웨이 설정에서 차단</span></div>
                </div>
              </section>
              <section class="os-card">
                <div class="os-card-h">최근 시스템 점검 <a routerLink="/agent/system">시스템 에이전트</a></div>
                @if (sys()?.reports?.[0]; as r) {
                  <div class="oc-report-head">
                    <span class="label" [class]="reportClass(r.status)">{{ reportLabel(r.status) }}</span>
                    <span class="oc-muted">{{ fmt(r.started_at) }} · {{ r.trigger === 'schedule' ? '예약' : '수동' }} · 도구 {{ r.tool_calls }}회</span>
                  </div>
                  <p class="oc-summary">{{ r.summary || '요약 없음' }}</p>
                } @else {
                  <p class="oc-empty">아직 점검 보고서가 없습니다. 시스템 에이전트를 켜면 주기적으로 생성됩니다.</p>
                }
              </section>
            </div>
            <div class="manage-section-title"><h2>메뉴</h2><small>각 화면은 실제 데이터를 조회합니다</small></div>
            <div class="oc-links">
              @for (item of sections.slice(1); track item.id) {
                <a class="oc-link" [routerLink]="item.route"><strong>{{ item.label }}</strong><span>{{ item.lead }}</span></a>
              }
            </div>
          }
        }

        @case ('llm') {
          <section class="manage-status-rail" aria-label="용도별 모델 상태">
            <div><span>기본 대화</span><strong [class.ok]="overview()?.keys?.configured">{{ overview()?.policy?.llm?.model || '미설정' }}</strong><small>{{ overview()?.policy?.llm?.provider || '키를 등록하고 연결하십시오' }}</small></div>
            <div><span>등록한 모델·키</span><strong>{{ keyProfiles().length }}</strong><small>등록된 연결 {{ readyKeyCount() }} · 인증 키 또는 자체 서버의 무인증 연결</small></div>
            <div><span>전용 용도</span><strong>{{ assignedRoleCount() }}/4</strong><small>코딩 · 임베딩 · 판단 · 보조 작업</small></div>
            <div><span>마지막 변경</span><strong>{{ fmt(overview()?.policy?.llm?.updatedAt || null) }}</strong><small>설정 버전 {{ keyRevision() }}</small></div>
          </section>

          <section class="os-card oc-form" aria-label="용도별 키 연결">
            <div class="os-card-h">용도별 키 연결</div>
            <p class="oc-hint">등록과 사용은 별개입니다. 코딩·판단·외부 임베딩은 연결한 키만 사용하며, 다른 용도의 키로 자동 대체하지 않습니다.</p>
            <form (ngSubmit)="saveRoutes()">
              <div class="oc-role-grid">
                @for (role of modelRoles; track role.id) {
                  <div class="oc-role-card" [attr.data-purpose]="role.id">
                    <strong>{{ role.label }}</strong><p>{{ role.description }}</p>
                    <label [for]="'key-route-' + role.id">사용할 키</label>
                    <select [id]="'key-route-' + role.id" [name]="'route-' + role.id" [(ngModel)]="modelRoutes[role.id]" [disabled]="busy()">
                      <option [ngValue]="null">{{ role.id === 'primary' ? '기본 키를 선택하십시오' : role.id === 'embedding' ? '기존 내부 검색 모델 유지' : '전용 모델 사용 안 함' }}</option>
                      @for (p of profilesFor(role.kind); track p.id) {
                        <option [ngValue]="p.id" [disabled]="!p.configured">{{ p.label }} · {{ p.provider }} / {{ p.model || '모델 미설정' }}{{ p.configured ? '' : ' (키 확인 필요)' }}</option>
                      }
                    </select>
                    <small>{{ roleStatus(role.id) }}</small>
                  </div>
                }
              </div>
              <p class="oc-hint">임베딩 모델을 바꾸면 문서 검색 벡터를 새 모델로 생성합니다. 자체 서버는 그 서버의 연산 자원을 사용하며, 외부 유료 공급자를 선택한 경우 해당 공급자의 요금 정책이 적용됩니다. 서로 다른 모델의 벡터는 섞지 않습니다.</p>
              <div class="oc-actions"><button class="btn btn-sm btn-primary" type="submit" [disabled]="busy() || !modelRoutes.primary">용도 연결 저장</button></div>
            </form>
          </section>

          <div class="manage-section-title"><h2>등록한 모델·키</h2><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="newProfile()">모델 추가</button></div>
          <clr-datagrid>
            <clr-dg-column>키 이름 · 공급자</clr-dg-column><clr-dg-column>모델 · 종류</clr-dg-column><clr-dg-column>연결한 용도</clr-dg-column><clr-dg-column>키 상태 · 지문</clr-dg-column><clr-dg-column>관리</clr-dg-column>
            @for (p of keyProfiles(); track p.id) {
              <clr-dg-row>
                <clr-dg-cell><strong>{{ p.label }}</strong><br><small>{{ p.provider || '공급자 미설정' }}</small></clr-dg-cell>
                <clr-dg-cell><code>{{ p.model || '모델 미설정' }}</code><br><small>{{ kindLabel(p.kind) }}</small></clr-dg-cell>
                <clr-dg-cell>@for (r of p.roles || []; track r) { <span class="label label-info">{{ roleLabel(r) }}</span> } @empty { <span class="oc-muted">미연결 · 호출하지 않음</span> }</clr-dg-cell>
                <clr-dg-cell><span class="label" [class.label-success]="p.configured" [class.label-warning]="!p.configured">{{ p.configured ? p.authMode === 'none' ? '자체 서버 · 인증 없음' : '키 등록됨' : p.state === 'unavailable' ? '확인 불가' : '연결 확인 필요' }}</span><br><code class="oc-fp">{{ p.authMode === 'none' ? '인증 키를 보관하지 않음' : p.fingerprint || '키 미등록' }}</code></clr-dg-cell>
                <clr-dg-cell><button class="btn btn-sm btn-link" [disabled]="busy()" (click)="editProfile(p)">수정·키 교체</button><button class="btn btn-sm btn-danger-outline" [disabled]="busy() || !!p.roles?.length" (click)="removeProfile(p)">삭제</button>@if (p.roles?.length) { <small>용도 연결 해제 후 삭제</small> }</clr-dg-cell>
              </clr-dg-row>
            }
          </clr-datagrid>

          <clr-modal [clrModalOpen]="modelDialogOpen()" (clrModalOpenChange)="!$event && closeProfileModal()" (keydown.escape)="closeProfileModal(); $event.stopPropagation()" [clrModalClosable]="!busy()" [clrModalSize]="'lg'">
            <h3 class="modal-title">{{ editingProfileId ? '모델 설정·키 교체' : '모델 추가' }}</h3>
            <div class="modal-body">
            <section class="oc-form oc-key-editor" aria-label="모델 등록 또는 수정">
            @if (message(); as m) { <clr-alert [clrAlertType]="m.type" [clrAlertClosable]="false"><clr-alert-item><span class="alert-text" role="alert">{{ m.text }}</span></clr-alert-item></clr-alert> }
            <p class="oc-hint">모델을 등록한 뒤 사용할 용도에 연결하십시오. 등록만으로 호출하거나 기존 모델을 교체하지 않습니다.</p>
            <form id="oc-profile-form" clrForm clrLayout="vertical" (ngSubmit)="saveProfile()" autocomplete="off">
              <fieldset class="oc-profile-fields" [disabled]="busy()">
              <clr-input-container><label>연결 이름</label><input clrInput name="profile-label" [(ngModel)]="keyForm.label" [readonly]="editingProfileId === 'legacy'" maxlength="80" placeholder="예: 개발팀 코딩 / 검색 임베딩" required></clr-input-container>
              <clr-select-container><label>모델 종류</label><select clrSelect name="profile-kind" [(ngModel)]="keyForm.kind" (ngModelChange)="changeProfileKind()" [disabled]="editingProfileId === 'legacy' || busy()"><option value="language">대화·코딩·보조 작업</option><option value="embedding">임베딩</option><option value="decision">판단 (Jev 또는 사용자 지정)</option></select></clr-select-container>
              <os-option-dropdown label="공급자 설정" [options]="profilePresetNames()" [value]="profilePreset" [disabled]="busy()" (valueChange)="profilePreset = $event; applyProfilePreset()" />
              <p class="oc-muted">자체 서버는 self-hosted 설정을 선택하고 주소·모델·인증 방식을 입력하십시오. 임베딩 연산은 연결한 서버에서 처리합니다.</p>
              @if (keyForm.kind === 'language' && keyForm.provider === 'openai-compatible') {
                <clr-select-container><label>통신 형식</label><select clrSelect name="profile-transport" [(ngModel)]="keyForm.api"><option value="openai-completions">OpenAI 호환 대화</option><option value="openai-responses">OpenAI 호환 Responses</option></select></clr-select-container>
              }
              <clr-select-container><label>서버 인증</label><select clrSelect name="profile-auth" [(ngModel)]="keyForm.authMode" (ngModelChange)="apiKey = ''" [disabled]="editingProfileId === 'legacy' || busy()"><option value="api-key">인증 키 사용</option><option value="none" [disabled]="keyForm.provider !== 'openai-compatible'">인증 없음 · 자체 서버</option></select><clr-control-helper>인증 없는 서버에 가짜 키를 저장하거나 다른 용도의 키를 보내지 않습니다.</clr-control-helper></clr-select-container>
              <div class="oc-grid">
                <clr-input-container><label>서비스 주소</label><input clrInput name="profile-url" [(ngModel)]="keyForm.baseUrl" [readonly]="keyForm.api === 'typesafe-systemone' || keyForm.api === 'google-embeddings'" placeholder="https://서버주소/v1"><clr-control-helper>{{ keyForm.provider === 'openai-compatible' ? '주소를 직접 등록할 수 있습니다. 서버에 따라 /v1 등 기본 경로까지 입력하십시오.' : '선택한 공급자의 공식 서비스 주소를 사용합니다.' }}</clr-control-helper></clr-input-container>
                <clr-input-container><label>모델</label><input clrInput name="profile-model" [(ngModel)]="keyForm.model" maxlength="128" placeholder="모델 이름" required></clr-input-container>
              </div>
              @if (keyForm.kind === 'language') { <clr-input-container><label>대체 모델 (쉼표 구분, 선택사항)</label><input clrInput name="profile-fallbacks" [(ngModel)]="profileFallbacks"><clr-control-helper>같은 키로 접근 가능한 모델만 입력하십시오.</clr-control-helper></clr-input-container> }
              @if (keyForm.kind === 'language') { <clr-input-container><label>콘솔 허용 모델 (쉼표 구분, 선택사항)</label><input clrInput name="profile-allowed-models" [(ngModel)]="profileAllowedModels"><clr-control-helper>기본·대체 모델을 포함하십시오. 비우면 이 공급자의 모델을 제한하지 않습니다.</clr-control-helper></clr-input-container> }
              @if (keyForm.authMode !== 'none') { <clr-password-container><label>{{ editingProfileId ? '새 키 (비우면 현재 키 유지)' : '새 키' }}</label><input clrPassword name="profile-api-key" [(ngModel)]="apiKey" autocomplete="new-password" spellcheck="false"><clr-control-helper>저장 후 원문은 다시 표시되지 않습니다. 공급자나 서비스 주소를 바꾸면 새 키를 입력해야 합니다.</clr-control-helper></clr-password-container> }
              @if (keyForm.api === 'openai-decision') { <p class="oc-muted">사용자 지정 판단 모델은 근거에 따른 값·사유를 반환합니다. Jev의 확률·신뢰도와 같은 보정된 측정값으로 취급하지 않습니다.</p> }
              @if (profileUrlProblem(); as problem) { <p class="oc-error" role="alert">{{ problem }}</p> }
              </fieldset>
            </form>
            </section>
            </div>
            <div class="modal-footer"><button class="btn btn-outline" type="button" [disabled]="busy()" (click)="closeProfileModal()">취소</button><button class="btn btn-primary" type="submit" form="oc-profile-form" [disabled]="busy() || !keyForm.label.trim() || !keyForm.model.trim() || !!profileUrlProblem() || (keyForm.authMode !== 'none' && !editingProfileId && apiKey.trim().length < 16)">{{ busy() ? '저장 중…' : editingProfileId ? '설정·키 저장' : keyForm.authMode === 'none' ? '모델 연결 등록' : '키 등록' }}</button></div>
          </clr-modal>
        }

        @case ('gateways') {
          @if (gw(); as g) {
            <section class="manage-status-rail" aria-label="게이트웨이 요약">
              <div><span>사용자 게이트웨이</span><strong>{{ userGateways().length }}</strong><small>네임스페이스 {{ g.namespace }}</small></div>
              <div><span>실행 중</span><strong class="ok">{{ userGateways().filter(isRunning).length }}</strong><small>Ready ≥ 1</small></div>
              <div><span>중지(유휴)</span><strong class="neutral">{{ stoppedCount() }}</strong><small>replica 0</small></div>
              <div><span>MCP</span><strong [class.ok]="g.mcp.state === 'ready'" [class.danger]="g.mcp.state !== 'ready'">{{ g.mcp.state }}</strong><small>rcc-ops-mcp {{ g.mcp.ready ?? '—' }}/{{ g.mcp.replicas ?? '—' }}</small></div>
              <div><span>허용 도구</span><strong>{{ enabledToolIds().length }}</strong><small>{{ enabledToolIds().join(', ') || '없음' }}</small></div>
            </section>
            <div class="manage-toolbar">
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><strong>사용자별 게이트웨이</strong><small>로그는 토큰·키·이메일·UUID를 가리고 대화 본문 줄을 제외합니다</small></span></div>
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><small>{{ loadedAt() ? '마지막 확인 ' + fmt(loadedAt()) : '조회 중' }}</small></span><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reload()">새로고침</button></div>
            </div>
            @if (g.runtimeError) {
              <clr-alert clrAlertType="warning" [clrAlertClosable]="false"><clr-alert-item><span class="alert-text">게이트웨이 목록 조회 실패: {{ g.runtimeError }}</span></clr-alert-item></clr-alert>
            }
            <clr-datagrid>
              <clr-dg-column>게이트웨이</clr-dg-column>
              <clr-dg-column>상태</clr-dg-column>
              <clr-dg-column>LLM rev</clr-dg-column>
              <clr-dg-column>최근 활동</clr-dg-column>
              <clr-dg-column>작업</clr-dg-column>
              @for (r of userGateways(); track r.name) {
                <clr-dg-row [class.oc-selected]="gwDetail()?.hash === r.hash">
                  <clr-dg-cell><button class="btn btn-sm btn-link oc-cell-link" (click)="openGateway(r.hash)" [disabled]="!r.hash"><code>{{ r.name }}</code></button></clr-dg-cell>
                  <clr-dg-cell>
                    <span class="label" [class.label-success]="r.ready > 0">{{ r.replicas === 0 ? '중지' : r.ready > 0 ? '실행 중' : '시작 중' }}</span>
                    @if (r.busy) { <span class="label label-info">대화 중</span> }
                  </clr-dg-cell>
                  <clr-dg-cell>{{ r.llmRevision || '—' }}</clr-dg-cell>
                  <clr-dg-cell>{{ fmt(r.lastActiveAt) }}</clr-dg-cell>
                  <clr-dg-cell>
                    <button class="btn btn-sm btn-link" [disabled]="busy() || !r.hash || r.replicas > 0" (click)="gatewayAction(r.hash, 'start')">시작</button>
                    <button class="btn btn-sm btn-link" [disabled]="busy() || !r.hash || r.replicas === 0" (click)="gatewayAction(r.hash, 'stop')">중지</button>
                    <button class="btn btn-sm btn-link" [disabled]="busy() || !r.hash || r.replicas === 0 || r.busy" (click)="gatewayAction(r.hash, 'restart')">재시작</button>
                  </clr-dg-cell>
                </clr-dg-row>
              }
              <clr-dg-placeholder>실행 중이거나 보관된 사용자 게이트웨이가 없습니다. 사용자가 AI 에이전트와 첫 대화를 시작하면 생성되고, 유휴 시간이 지나면 0으로 축소됩니다.</clr-dg-placeholder>
            </clr-datagrid>
            <p class="oc-muted oc-note">상시 실행되는 <code>rcc-system-agent</code>는 <a routerLink="/agent/system">시스템 에이전트</a> 화면에서 관리합니다.</p>
          }
          @if (gwDetail(); as d) {
            <div class="manage-section-title"><h2>{{ d.name }}</h2><small>{{ d.state }} · Ready {{ d.ready }}/{{ d.replicas }}</small></div>
            <div class="oc-grid">
              <section class="os-card">
                <div class="os-card-h">실행 정보</div>
                <div class="oc-props">
                  <div><span>이미지</span><code class="oc-wrap">{{ d.image || '—' }}</code></div>
                  <div><span>리소스</span><strong>요청 {{ d.resources?.requests?.['cpu'] || '—' }} / {{ d.resources?.requests?.['memory'] || '—' }} · 한도 {{ d.resources?.limits?.['cpu'] || '—' }} / {{ d.resources?.limits?.['memory'] || '—' }}</strong></div>
                  <div><span>config digest</span><code>{{ d.configDigest || '—' }}</code></div>
                  <div><span>생성</span><strong>{{ fmt(d.createdAt || null) }}</strong></div>
                  <div><span>최근 활동</span><strong>{{ fmt(d.record?.last_active_at || null) }}</strong></div>
                </div>
              </section>
              <section class="os-card">
                <div class="os-card-h">허용 도구 · MCP</div>
                <div class="oc-chips">@for (t of d.allowedTools || []; track t) { <code>{{ t }}</code> } @empty { <span class="oc-muted">없음</span> }</div>
                @for (m of d.mcp || []; track m.id) {
                  <div class="oc-props"><div><span>{{ m.id }}</span><strong>{{ m.enabled ? '사용' : '중지' }}</strong><code class="oc-wrap">{{ m.url }}</code></div></div>
                }
              </section>
            </div>
            <section class="os-card">
              <div class="os-card-h">Pod</div>
              <div class="oc-table-scroll"><table class="table oc-table">
                <thead><tr><th>이름</th><th>단계</th><th>Ready</th><th>재시작</th><th>시작</th><th>노드</th></tr></thead>
                <tbody>
                  @for (p of d.pods; track p.name) {
                    <tr><td><code>{{ p.name }}</code></td><td>{{ p.phase }}</td><td>{{ p.ready ? 'Ready' : 'NotReady' }}</td><td>{{ p.restarts }}</td><td>{{ fmt(p.startedAt) }}</td><td>{{ p.node || '—' }}</td></tr>
                  } @empty { <tr><td colspan="6" class="oc-muted">실행 중인 Pod가 없습니다.</td></tr> }
                </tbody>
              </table></div>
            </section>
            <section class="os-card">
              <div class="os-card-h">정리된 설정 <span class="oc-muted">비밀값 제거</span></div>
              <pre class="oc-pre">{{ d.config | json }}</pre>
            </section>
            <section class="os-card">
              <div class="os-card-h">최근 로그 <span class="oc-muted">마스킹 · 최대 200줄 · MFA 필요</span><button class="btn btn-sm btn-outline" (click)="loadGatewayLogs(d.hash)" [disabled]="busy()">로그 불러오기</button></div>
              @if (gwLogs(); as l) {
                <p class="oc-muted oc-pad">{{ l.pod || 'Pod 없음' }} · {{ l.lines.length }}줄 · 대화 본문 포함으로 제외 {{ l.dropped }}줄</p>
                <pre class="oc-pre">{{ l.lines.join(newline) }}</pre>
              } @else {
                <p class="oc-empty">로그는 요청할 때만 조회하며 감사에 기록됩니다.</p>
              }
            </section>
          }
        }

        @case ('system') {
          @if (sys(); as y) {
            <section class="manage-status-rail" aria-label="시스템 에이전트 상태">
              <div><span>주기 점검</span><strong [class.ok]="y.enabled" [class.neutral]="!y.enabled">{{ y.enabled ? '사용' : '중지' }}</strong><small>{{ y.intervalMinutes }}분 주기</small></div>
              <div><span>게이트웨이</span><strong [class.ok]="y.runtime?.state === 'ready'">{{ runtimeLabel(y.runtime?.state) }}</strong><small>{{ y.name }}</small></div>
              <div><span>모델</span><strong>{{ y.effectiveModel || '—' }}</strong><small>{{ y.model ? '시스템 전용' : 'LLM 기본값' }}</small></div>
              <div><span>최근 결과</span><strong [class.ok]="y.reports[0]?.status === 'ok'" [class.warn]="y.reports[0]?.status === 'warn'" [class.danger]="y.reports[0]?.status === 'critical' || y.reports[0]?.status === 'failed'">{{ y.reports[0] ? reportLabel(y.reports[0].status) : '—' }}</strong><small>{{ y.reports[0] ? fmt(y.reports[0].started_at) : '보고서 없음' }}</small></div>
              <div><span>도구 · 스킬</span><strong>{{ y.tools.length }} · {{ y.skills.length }}</strong><small>읽기 전용 · propose_change 없음</small></div>
            </section>
            <div class="oc-grid">
              <section class="os-card oc-form">
                <div class="os-card-h">점검 설정</div>
                <form clrForm clrLayout="vertical" (ngSubmit)="saveSystem()">
                  <clr-toggle-container>
                    <label>주기 점검</label>
                    <clr-toggle-wrapper>
                      <input type="checkbox" clrToggle name="sys-enabled" [(ngModel)]="system.enabled">
                      <label>{{ system.enabled ? '사용' : '중지' }}</label>
                    </clr-toggle-wrapper>
                  </clr-toggle-container>
                  <clr-input-container>
                    <label>주기(분)</label>
                    <input clrInput type="number" name="sys-interval" min="15" max="1440" [(ngModel)]="system.intervalMinutes">
                    <clr-control-helper>15–1440분. 1회 점검은 LLM 토큰을 사용합니다.</clr-control-helper>
                  </clr-input-container>
                  <clr-input-container>
                    <label>모델(비우면 LLM 기본값)</label>
                    <input clrInput name="sys-model" [(ngModel)]="system.model" [placeholder]="y.llmModel || ''">
                  </clr-input-container>
                  <div class="oc-actions">
                    <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">저장</button>
                    <button class="btn btn-sm btn-outline" type="button" [disabled]="busy() || y.running" (click)="runSystemCheck()">{{ y.running ? '점검 중…' : '지금 점검' }}</button>
                  </div>
                </form>
              </section>
              <section class="os-card">
                <div class="os-card-h">점검 범위</div>
                <div class="oc-props oc-props-narrow">
                  <div><span>대상 네임스페이스</span><strong>polyon-rcc · polyon-rcc-data · polyon-rcc-change</strong></div>
                  <div><span>허용 도구</span><span class="oc-chips">@for (t of y.tools; track t) { <code>{{ t }}</code> }</span></div>
                  <div><span>스킬</span><span class="oc-chips">@for (s of y.skills; track s) { <code>{{ s }}</code> } @empty { <span class="oc-muted">없음</span> }</span></div>
                  <div><span>알림</span><strong>경고 이상 → RCC 알림(헤더 알림함)</strong></div>
                </div>
              </section>
            </div>
            <div class="manage-toolbar">
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><strong>점검 보고서</strong><small>최근 10건 · 보관 {{ y.reportRetentionDays }}일</small></span></div>
              <div class="manage-toolbar-group"><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reload()">새로고침</button></div>
            </div>
            <clr-datagrid>
              <clr-dg-column>시작</clr-dg-column>
              <clr-dg-column>구분</clr-dg-column>
              <clr-dg-column>판정</clr-dg-column>
              <clr-dg-column>요약</clr-dg-column>
              <clr-dg-column>도구 호출</clr-dg-column>
              @for (r of y.reports; track r.id) {
                <clr-dg-row [class.oc-selected]="report()?.id === r.id">
                  <clr-dg-cell><button class="btn btn-sm btn-link oc-cell-link" (click)="openReport(r.id)">{{ fmt(r.started_at) }}</button></clr-dg-cell>
                  <clr-dg-cell>{{ r.trigger === 'schedule' ? '예약' : '수동' }}</clr-dg-cell>
                  <clr-dg-cell><span class="label" [class]="reportClass(r.status)">{{ reportLabel(r.status) }}</span>@if (r.notified) { <span class="label label-info">알림</span> }</clr-dg-cell>
                  <clr-dg-cell>{{ r.summary || '—' }}</clr-dg-cell>
                  <clr-dg-cell>{{ r.tool_calls }}</clr-dg-cell>
                </clr-dg-row>
              }
              <clr-dg-placeholder>아직 보고서가 없습니다.</clr-dg-placeholder>
            </clr-datagrid>
            @if (report(); as rp) {
              <section class="os-card">
                <div class="os-card-h">보고서 · {{ fmt(rp.started_at) }} <span class="label" [class]="reportClass(rp.status)">{{ reportLabel(rp.status) }}</span>
                  <button type="button" class="btn btn-sm btn-link oc-ask" (click)="askAboutReport(rp)">AI에게 물어보기</button></div>
                @if (rp.findings.length) {
                  <ul class="oc-findings">@for (f of rp.findings; track $index) { <li>{{ f }}</li> }</ul>
                }
                <pre class="oc-pre">{{ rp.report }}</pre>
              </section>
            }
          }
        }

        @case ('skills') {
          @if (tools(); as t) {
            <section class="manage-status-rail" aria-label="스킬·도구 요약">
              <div><span>활성 도구</span><strong>{{ countOn(toolState) }} / {{ t.tools.length }}</strong><small>rcc-ops MCP</small></div>
              <div><span>활성 스킬</span><strong>{{ countOn(skillState) }} / {{ skills()?.skills?.length ?? 0 }}</strong><small>RCC 운영 스킬 팩</small></div>
              <div><span>스킬 팩</span><strong>{{ skills()?.digest || '—' }}</strong><small>저장소 버전 · 읽기 전용</small></div>
              <div><span>항상 차단</span><strong>{{ t.deniedAlways.length }}</strong><small>셸·파일·웹·브라우저 등</small></div>
            </section>
            <div class="manage-section-title"><h2>rcc-ops MCP 도구</h2><small>허용 목록에 있는 도구만 게이트웨이가 볼 수 있습니다</small></div>
            <form (ngSubmit)="saveTools()">
              <clr-datagrid>
                <clr-dg-column>사용</clr-dg-column><clr-dg-column>도구</clr-dg-column><clr-dg-column>종류</clr-dg-column><clr-dg-column>설명</clr-dg-column>
                @for (tool of t.tools; track tool.id) {
                  <clr-dg-row>
                    <clr-dg-cell><input type="checkbox" clrCheckbox [name]="'tool-' + tool.id" [(ngModel)]="toolState[tool.id]" [attr.aria-label]="tool.title"></clr-dg-cell>
                    <clr-dg-cell><strong>{{ tool.title }}</strong><code class="oc-block">{{ tool.id }}</code></clr-dg-cell>
                    <clr-dg-cell><span class="label" [class.label-purple]="tool.kind === 'proposal'">{{ tool.kind === 'proposal' ? 'PR 제안' : '읽기' }}</span></clr-dg-cell>
                    <clr-dg-cell>{{ tool.description }}</clr-dg-cell>
                  </clr-dg-row>
                }
              </clr-datagrid>
              <div class="oc-actions"><button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">도구 저장</button></div>
            </form>
            <p class="oc-muted">항상 차단: {{ t.deniedAlways.join(', ') }}</p>
          }
          @if (skills(); as sk) {
            <div class="manage-section-title"><h2>RCC 운영 스킬</h2><small>{{ sk.mount }} · 켠 스킬만 에이전트 지침에 포함(다음 대화부터)</small></div>
            <form (ngSubmit)="saveSkills()">
              <clr-datagrid>
                <clr-dg-column>사용</clr-dg-column><clr-dg-column>스킬</clr-dg-column><clr-dg-column>버전</clr-dg-column><clr-dg-column>설명</clr-dg-column>
                @for (skill of sk.skills; track skill.name) {
                  <clr-dg-row>
                    <clr-dg-cell><input type="checkbox" clrCheckbox [name]="'skill-' + skill.name" [(ngModel)]="skillState[skill.name]" [attr.aria-label]="skill.name"></clr-dg-cell>
                    <clr-dg-cell><code>{{ skill.name }}</code></clr-dg-cell>
                    <clr-dg-cell>v{{ skill.version }}</clr-dg-cell>
                    <clr-dg-cell>{{ skill.description }}</clr-dg-cell>
                  </clr-dg-row>
                }
              </clr-datagrid>
              <div class="oc-actions"><button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">스킬 저장</button></div>
            </form>
          }
        }

        @case ('activity') {
          @if (usage(); as u) {
            <section class="manage-status-rail" aria-label="사용량 요약">
              <div><span>기간</span><strong>{{ u.days }}일</strong><small>{{ u.scope === 'all' ? '전체 사용자' : '본인' }}</small></div>
              <div><span>대화 턴</span><strong>{{ u.totals.turns }}</strong><small>완료된 요청</small></div>
              <div><span>입력 토큰</span><strong>{{ num(u.totals.inputTokens) }}</strong><small>input</small></div>
              <div><span>출력 토큰</span><strong>{{ num(u.totals.outputTokens) }}</strong><small>output</small></div>
              <div><span>세션</span><strong>{{ sessions().length }}</strong><small>메타데이터만</small></div>
              <div><span>변경 제안</span><strong>{{ proposals().length }}</strong><small>Gitea PR</small></div>
            </section>
          }
          <div class="manage-toolbar">
            <div class="manage-toolbar-group">
              @for (v of activityViews; track v.id) {
                <button class="manage-filter-button" [class.active]="activityView() === v.id" (click)="activityView.set(v.id)">{{ v.label }}</button>
              }
            </div>
            <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><small>{{ loadedAt() ? '마지막 확인 ' + fmt(loadedAt()) : '조회 중' }}</small></span><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reload()">새로고침</button></div>
          </div>
          @switch (activityView()) {
            @case ('usage') {
              <clr-datagrid>
                <clr-dg-column>사용자</clr-dg-column><clr-dg-column>턴</clr-dg-column><clr-dg-column>입력</clr-dg-column><clr-dg-column>출력</clr-dg-column><clr-dg-column>합계</clr-dg-column>
                @for (row of usage()?.users || []; track row.userId) {
                  <clr-dg-row>
                    <clr-dg-cell><code>{{ short(row.userId) }}</code></clr-dg-cell><clr-dg-cell>{{ row.turns }}</clr-dg-cell><clr-dg-cell>{{ num(row.inputTokens) }}</clr-dg-cell><clr-dg-cell>{{ num(row.outputTokens) }}</clr-dg-cell><clr-dg-cell>{{ num(row.totalTokens) }}</clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>최근 30일 사용량이 없습니다.</clr-dg-placeholder>
              </clr-datagrid>
            }
            @case ('sessions') {
              <clr-datagrid>
                <clr-dg-column>세션</clr-dg-column><clr-dg-column>사용자</clr-dg-column><clr-dg-column>메시지</clr-dg-column><clr-dg-column>생성</clr-dg-column><clr-dg-column>최근</clr-dg-column>
                @for (s of sessions(); track s.id) {
                  <clr-dg-row>
                    <clr-dg-cell><code>{{ short(s.id) }}</code></clr-dg-cell><clr-dg-cell><code>{{ short(s.user_id) }}</code></clr-dg-cell>
                    <clr-dg-cell>{{ s.message_count }}</clr-dg-cell><clr-dg-cell>{{ fmt(s.created_at) }}</clr-dg-cell><clr-dg-cell>{{ fmt(s.last_message_at) }}</clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>세션이 없습니다. 제목과 내용은 본인만 볼 수 있습니다.</clr-dg-placeholder>
              </clr-datagrid>
            }
            @case ('proposals') {
              <clr-datagrid>
                <clr-dg-column>제목</clr-dg-column><clr-dg-column>대상</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>PR</clr-dg-column><clr-dg-column>생성</clr-dg-column><clr-dg-column>승인</clr-dg-column>
                @for (p of proposals(); track p.id) {
                  <clr-dg-row>
                    <clr-dg-cell>{{ p.title }}</clr-dg-cell>
                    <clr-dg-cell><code>{{ p.operation }}</code> {{ p.kind }}/{{ p.namespace }}/{{ p.name }}</clr-dg-cell>
                    <clr-dg-cell><span class="label">{{ p.status }}</span> @if (p.error) { <small>{{ p.error }}</small> }</clr-dg-cell>
                    <clr-dg-cell>@if (pullUrl(p); as url) { <a [href]="url" target="_blank" rel="noopener noreferrer">#{{ p.pull_number }}</a> } @else { — }</clr-dg-cell>
                    <clr-dg-cell>{{ fmt(p.created_at) }}</clr-dg-cell>
                    <clr-dg-cell><button class="btn btn-sm btn-link" [disabled]="busy() || p.status !== 'proposed' || !p.change_request_id" (click)="approve(p)">승인</button></clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>변경 제안이 없습니다. 제안은 사용자 승인 후에만 반영됩니다.</clr-dg-placeholder>
              </clr-datagrid>
              @if (approving(); as target) {
                <section class="os-card oc-form">
                  <div class="os-card-h">승인 · {{ target.title }}</div>
                  <form clrForm clrLayout="vertical" (ngSubmit)="confirmApprove()">
                    <clr-textarea-container>
                      <label>승인 사유</label>
                      <textarea clrTextarea name="approve-reason" [(ngModel)]="approveReason" rows="2" minlength="8"></textarea>
                    </clr-textarea-container>
                    <div class="oc-actions">
                      <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy() || approveReason.trim().length < 8">승인</button>
                      <button class="btn btn-sm btn-outline" type="button" (click)="approving.set(null)">취소</button>
                    </div>
                  </form>
                </section>
              }
            }
            @case ('audit') {
              <clr-datagrid>
                <clr-dg-column>시각</clr-dg-column><clr-dg-column>주체</clr-dg-column><clr-dg-column>동작</clr-dg-column><clr-dg-column>대상</clr-dg-column><clr-dg-column>결과</clr-dg-column>
                @for (a of audit(); track a.id) {
                  <clr-dg-row>
                    <clr-dg-cell>{{ fmt(a.at) }}</clr-dg-cell><clr-dg-cell>{{ actorLabel(a.actor_kind) }} <code>{{ short(a.actor_id) }}</code></clr-dg-cell>
                    <clr-dg-cell><code>{{ a.action }}</code></clr-dg-cell><clr-dg-cell>{{ a.target }}</clr-dg-cell><clr-dg-cell><span class="label" [class.label-success]="a.result === 'ok'" [class.label-danger]="a.result !== 'ok'">{{ a.result }}</span></clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>감사 기록이 없습니다.</clr-dg-placeholder>
              </clr-datagrid>
            }
          }
        }

        @case ('retention') {
          @if (overview(); as o) {
            <section class="manage-status-rail" aria-label="보존 정책 요약">
              <div><span>에이전트</span><strong [class.ok]="o.policy.enabled" [class.neutral]="!o.policy.enabled">{{ o.policy.enabled ? '사용' : '비활성' }}</strong><small>전체 사용자 대화</small></div>
              <div><span>기본 보관</span><strong>{{ o.policy.defaultRetentionDays }}일</strong><small>새 대화 기본값</small></div>
              <div><span>최대 보관</span><strong>{{ o.policy.maxRetentionDays }}일</strong><small>사용자 설정 상한</small></div>
              <div><span>유휴 축소</span><strong>{{ o.policy.idleMinutes }}분</strong><small>게이트웨이 replica 0</small></div>
              <div><span>점검 보고서</span><strong>{{ sys()?.reportRetentionDays ?? '—' }}일</strong><small>시스템 에이전트</small></div>
            </section>
          }
          <div class="oc-grid">
            <section class="os-card oc-form">
              <div class="os-card-h">대화 · 게이트웨이</div>
              <form clrForm clrLayout="vertical" (ngSubmit)="saveConfig()">
                <clr-toggle-container>
                  <label>AI 에이전트</label>
                  <clr-toggle-wrapper>
                    <input type="checkbox" clrToggle name="enabled" [(ngModel)]="policy.enabled">
                    <label>{{ policy.enabled ? '사용' : '비활성' }}</label>
                  </clr-toggle-wrapper>
                </clr-toggle-container>
                <clr-input-container>
                  <label>기본 보관 기간(일)</label>
                  <input clrInput type="number" name="defaultRetentionDays" min="1" max="3650" [(ngModel)]="policy.defaultRetentionDays">
                </clr-input-container>
                <clr-input-container>
                  <label>최대 보관 기간(일)</label>
                  <input clrInput type="number" name="maxRetentionDays" min="1" max="3650" [(ngModel)]="policy.maxRetentionDays">
                  <clr-control-helper>사용자는 내 정보에서 이 값 이하로만 정할 수 있습니다.</clr-control-helper>
                </clr-input-container>
                <clr-input-container>
                  <label>유휴 게이트웨이 축소(분)</label>
                  <input clrInput type="number" name="idleMinutes" min="5" max="1440" [(ngModel)]="policy.idleMinutes">
                </clr-input-container>
                <div class="oc-actions">
                  <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">정책 저장</button>
                  <button class="btn btn-sm btn-outline" type="button" [disabled]="busy()" (click)="purgeNow()">지금 만료 대화 정리</button>
                </div>
              </form>
            </section>
            <section class="os-card oc-form">
              <div class="os-card-h">시스템 점검 보고서</div>
              <form clrForm clrLayout="vertical" (ngSubmit)="saveReportRetention()">
                <clr-input-container>
                  <label>보고서 보관 기간(일)</label>
                  <input clrInput type="number" name="reportRetentionDays" min="7" max="365" [(ngModel)]="reportRetentionDays">
                  <clr-control-helper>7–365일. 시스템 에이전트 주기마다 오래된 보고서를 삭제합니다.</clr-control-helper>
                </clr-input-container>
                <div class="oc-actions"><button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">보고서 보관 저장</button></div>
              </form>
            </section>
          </div>
        }

        @case ('version') {
          @if (ver(); as v) {
            <section class="manage-status-rail" aria-label="R2D2와 OpenClaw 버전 구분">
              <div><span>R2D2(22) 관리 패키지</span><strong>{{ v.r2d2.packageVersion || '미확인' }}</strong><small>빌드 {{ v.r2d2.build || '미확인' }}</small></div>
              <div><span>확인된 실행 엔진</span><strong>{{ v.openclaw.currentVersions.length ? v.openclaw.currentVersions.join(' · ') : '미확인 / 미실행' }}</strong><small>OpenClaw · 승인 대상 {{ v.openclaw.approvedVersion }}</small></div>
              <div><span>업스트림 최신 안정 버전</span><strong [class.warn]="v.upstream.state !== 'checked'">{{ v.upstream.version || '미확인' }}</strong><small>{{ v.upstream.state === 'checked' ? '공식 릴리스 확인' : v.upstream.state === 'stale' ? '마지막 확인값 · 재조회 실패' : '조회 불가' }} · {{ fmt(v.upstream.checkedAt) }}</small></div>
            </section>
            @if (v.upstream.error) { <div class="alert alert-warning"><div class="alert-items"><div class="alert-item"><span class="alert-text">{{ v.upstream.error }}. 마지막 확인 시각의 자료이며 현재 최신 상태를 확인한 것은 아닙니다.</span></div></div></div> }
            @if (!v.openclaw.configuredMatchesApproved) { <div class="alert alert-warning"><div class="alert-items"><div class="alert-item"><span class="alert-text">게이트웨이 생성 설정이 승인 이미지와 다릅니다. 생성 설정 버전 {{ v.openclaw.configuredVersion || '미확인' }} · 승인 {{ v.openclaw.approvedVersion }}</span></div></div></div> }
            <section class="openclaw-section" aria-label="게이트웨이별 실제 실행 버전">
              <div class="section-header">게이트웨이별 실제 실행 버전</div>
              <div class="openclaw-section-body">
                <p class="oc-muted">승인·배포 설정과 실행 상태는 별개입니다. 실행 버전은 준비된 실행 인스턴스의 고정 이미지로 확인하며, 중지·전환·미확인 상태를 최신 버전으로 간주하지 않습니다.</p>
                <clr-datagrid>
                  <clr-dg-column>실행 환경</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>실행 버전</clr-dg-column><clr-dg-column>배포 설정 버전</clr-dg-column>
                  @for (r of v.openclaw.runtimes; track r.name) {
                    <clr-dg-row>
                      <clr-dg-cell><strong>{{ r.name === 'rcc-system-agent' ? 'RCC 시스템 에이전트' : '사용자 게이트웨이' }}</strong><span class="oc-muted oc-block">{{ r.name }}</span></clr-dg-cell>
                      <clr-dg-cell>{{ runtimeLabel(r.state) }}</clr-dg-cell>
                      <clr-dg-cell>{{ r.evidence === 'not-running' ? '미실행' : r.evidence === 'mixed' ? '전환 중 · ' + r.versions.join(' / ') : r.version || '미확인' }}</clr-dg-cell>
                      <clr-dg-cell>{{ r.configuredVersion || '미확인' }}</clr-dg-cell>
                    </clr-dg-row>
                  }
                </clr-datagrid>
              </div>
            </section>
            <section class="manage-status-rail" aria-label="버전 · 상태 요약">
              <div><span>Agent plane</span><strong [class.ok]="v.configured" [class.danger]="!v.configured">{{ v.configured ? '구성됨' : '미구성' }}</strong><small>{{ v.namespace }}</small></div>
              <div><span>LLM</span><strong [class.ok]="v.state === 'ready'" [class.warn]="v.state !== 'ready'">{{ stateLabel(v.state) }}</strong><small>{{ v.llm.provider || '—' }} · {{ v.llm.model || '—' }} · rev {{ v.llm.revision }}</small></div>
              <div><span>MCP</span><strong [class.ok]="v.mcp.state === 'ready'" [class.danger]="v.mcp.state !== 'ready'">{{ v.mcp.state }}</strong><small>{{ v.mcp.name }} {{ v.mcp.ready ?? '—' }}/{{ v.mcp.replicas ?? '—' }}</small></div>
              <div><span>시스템 에이전트</span><strong [class.ok]="v.system.state === 'ready'" [class.neutral]="!v.system.enabled">{{ v.system.enabled ? runtimeLabel(v.system.state) : '중지' }}</strong><small>{{ v.system.name }}</small></div>
              <div><span>사용자 게이트웨이</span><strong>{{ v.gateways ? v.gateways.running + ' / ' + v.gateways.total : '—' }}</strong><small>실행 중 / 전체</small></div>
            </section>
            <div class="manage-toolbar">
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><strong>구성 요소</strong><small>이미지는 digest로 고정됩니다</small></span></div>
              <div class="manage-toolbar-group"><span class="manage-toolbar-copy"><small>마지막 확인 {{ fmt(v.checkedAt) }}</small></span><button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reload()">새로고침</button></div>
            </div>
            <clr-datagrid>
              <clr-dg-column>구성 요소</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>버전 · 이미지</clr-dg-column>
              <clr-dg-row>
                <clr-dg-cell><strong>R2D2(22) 빌드 정보</strong></clr-dg-cell><clr-dg-cell><span class="label label-info">관리 패키지</span></clr-dg-cell>
                <clr-dg-cell>{{ v.r2d2.packageVersion || '미확인' }} · {{ v.r2d2.build || '빌드 미확인' }}<span class="oc-muted oc-block">생성 {{ fmt(v.r2d2.builtAt) }}</span><code class="oc-wrap">{{ v.r2d2.sourceDigest || '소스 지문 미확인' }}</code><span class="oc-muted oc-block">저장소 {{ v.r2d2.sourceCommit || '미확인' }}{{ v.r2d2.modified ? ' · 작업 변경 포함' : '' }}</span></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>업스트림 최신 안정 버전</strong></clr-dg-cell><clr-dg-cell><span class="label" [class.label-warning]="v.upstream.state !== 'checked'">{{ v.upstream.state === 'checked' ? '공식 확인' : v.upstream.state === 'stale' ? '이전 확인값' : '미확인' }}</span></clr-dg-cell>
                <clr-dg-cell>@if (v.upstream.url) { <a [href]="v.upstream.url" target="_blank" rel="noopener noreferrer">OpenClaw {{ v.upstream.version }}</a> } @else { 미확인 }<span class="oc-muted oc-block">발행 {{ fmt(v.upstream.publishedAt) }} · 확인 {{ fmt(v.upstream.checkedAt) }}</span></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>RCC 백엔드</strong></clr-dg-cell><clr-dg-cell><span class="label label-success">실행 중</span></clr-dg-cell>
                <clr-dg-cell><code class="oc-wrap">{{ v.backend.image || '—' }}</code><span class="oc-muted oc-block">앱 버전 {{ v.backend.version }}</span></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>OpenClaw 승인 배포 대상</strong></clr-dg-cell><clr-dg-cell><span class="label label-info">고정 이미지</span></clr-dg-cell>
                <clr-dg-cell><strong>{{ v.openclaw.approvedVersion }}</strong><code class="oc-wrap oc-block">{{ v.openclaw.image }}</code><span class="oc-muted oc-block">소스 {{ v.openclaw.sourceCommit }}</span></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>rcc-ops-mcp</strong></clr-dg-cell><clr-dg-cell><span class="label" [class.label-success]="v.mcp.state === 'ready'" [class.label-danger]="v.mcp.state !== 'ready'">{{ v.mcp.state }}</span></clr-dg-cell>
                <clr-dg-cell><code class="oc-wrap">{{ v.mcp.image || v.mcp.error || '—' }}</code></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>시스템 에이전트</strong></clr-dg-cell><clr-dg-cell><span class="label" [class.label-success]="v.system.state === 'ready'">{{ runtimeLabel(v.system.state) }}</span></clr-dg-cell>
                <clr-dg-cell><code class="oc-wrap">{{ v.system.image || v.system.error || '—' }}</code></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>RCC 운영 스킬 팩</strong></clr-dg-cell><clr-dg-cell><span class="label label-info">{{ v.skills.items.length }}개</span></clr-dg-cell>
                <clr-dg-cell><code>{{ v.skills.digest }}</code> <span class="oc-muted">@for (s of v.skills.items; track s.name) { {{ s.name }} v{{ s.version }}{{ $last ? '' : ' · ' }} }</span></clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>LLM</strong></clr-dg-cell><clr-dg-cell><span class="label" [class.label-success]="v.llm.keyConfigured" [class.label-warning]="!v.llm.keyConfigured">{{ v.llm.keyConfigured ? '키 설정됨' : '키 미설정' }}</span></clr-dg-cell>
                <clr-dg-cell>{{ v.llm.provider || '—' }} · {{ v.llm.model || '—' }} · revision {{ v.llm.revision }}</clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>도구</strong></clr-dg-cell><clr-dg-cell><span class="label">{{ v.tools.enabled }} / {{ v.tools.catalog }}</span></clr-dg-cell>
                <clr-dg-cell>읽기 전용 Kubernetes 도구 + propose_change(사용자 게이트웨이만)</clr-dg-cell>
              </clr-dg-row>
              <clr-dg-row>
                <clr-dg-cell><strong>운영 통제</strong></clr-dg-cell><clr-dg-cell><span class="label label-info">기존 권한 유지</span></clr-dg-cell>
                <clr-dg-cell>관리 화면 {{ v.openclaw.controlUi === null ? '미확인' : v.openclaw.controlUi ? '제공' : '중지' }} · 터미널 제한 · 검증된 플러그인 설치만 허용</clr-dg-cell>
              </clr-dg-row>
            </clr-datagrid>
          }
        }
      }
      <clr-modal [clrModalOpen]="stepUpOpen()" (clrModalOpenChange)="!$event && cancelStepUp()" (keydown.escape)="cancelStepUp(); $event.stopPropagation()" [clrModalClosable]="!stepUpBusy()" [clrModalSize]="'sm'">
        <h3 class="modal-title">추가 인증</h3>
        <div class="modal-body" aria-label="추가 인증 입력">
          <p>{{ stepUpLabel() === '현재 세션 인증' ? '인증 앱의 현재 6자리 코드를 입력하십시오.' : '인증이 완료되면 ‘' + stepUpLabel() + '’ 요청을 한 번 이어갑니다.' }}</p>
          @if (stepUpState() === 'loading') { <p role="status">등록된 인증 앱을 확인하고 있습니다.</p> }
          @else if (stepUpState() === 'missing') { <p>이 계정에는 등록된 인증 앱이 없습니다.</p><a routerLink="/me" [queryParams]="{ tab: 'security' }" (click)="cancelStepUp()">내 정보 · 보안에서 인증 앱 등록</a> }
          @else if (stepUpState() === 'error') { <p class="oc-error" role="alert">인증 앱을 확인하지 못했습니다. 연결 상태를 확인해 다시 시도하십시오.</p><button class="btn btn-sm btn-outline" type="button" (click)="loadStepUpFactor()">다시 확인</button> }
          @else if (stepUpState() === 'ready') {
            <form id="oc-step-up-form" clrForm clrLayout="vertical" (ngSubmit)="verifyStepUp()" autocomplete="off">
              <clr-input-container><label>인증 앱 6자리 코드</label><input clrInput name="step-up-code" [(ngModel)]="stepUpCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" [disabled]="stepUpBusy()" required></clr-input-container>
            </form>
          }
          @if (stepUpError()) { <p class="oc-error" role="alert">{{ stepUpError() }}</p> }
        </div>
        <div class="modal-footer"><button class="btn btn-outline" type="button" [disabled]="stepUpBusy()" (click)="cancelStepUp()">취소</button><button class="btn btn-primary" type="submit" form="oc-step-up-form" [disabled]="stepUpBusy() || stepUpState() !== 'ready' || !validStepUpCode()">{{ stepUpBusy() ? '확인 중…' : '인증' }}</button></div>
      </clr-modal>
    </div>
  `,
  styles: [
    `
      /* 반응형: 뷰포트가 아니라 실제 본문 폭(오른쪽 AI 패널이 열리면 줄어듦)에 맞춘다. */
      :host { display: block; container: ocpage / inline-size; }
      .os-card { margin: 0 0 0.85rem; border: 1px solid var(--os-hairline); background: var(--os-canvas); container: occard / inline-size; min-width: 0; }
      .os-card-h { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.5rem; padding: 0.55rem 0.9rem; border-bottom: 1px solid var(--os-hairline); background: var(--os-surface-1); font-weight: 600; font-size: 0.8rem; }
      .oc-ask { margin: 0 0 0 auto; }
      .oc-grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 0 1rem; }
      @media (max-width: 1100px) { .oc-grid { grid-template-columns: minmax(0, 1fr); } }
      .openclaw-page .manage-status-rail { grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); grid-template-columns: none; }
      @media (max-width: 900px) { .openclaw-page .manage-status-rail { grid-auto-flow: row; grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      .oc-block { display: block; margin-top: 0.1rem; }
      .oc-note { margin: 0.5rem 0 0; }
      .oc-props.oc-props-narrow > div { grid-template-columns: 7.5rem minmax(0, 1fr); }
      .oc-props-narrow strong { white-space: normal; overflow-wrap: anywhere; }
      .oc-props-narrow .oc-chips code { white-space: nowrap; }
      .oc-fp { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.68rem; }
      .oc-grid > .os-card { margin: 0 0 0.85rem; }
      .os-card-h a { font-weight: 400; font-size: 0.72rem; }
      .os-card-h .oc-muted { margin-left: 0.5rem; margin-right: auto; }
      .oc-props { display: grid; }
      .oc-props > div { display: grid; grid-template-columns: 10rem minmax(0, 1fr) auto; gap: 0.75rem; align-items: baseline; padding: 0.5rem 0.9rem; border-bottom: 1px solid var(--os-hairline); font-size: 0.75rem; }
      .oc-props > div:last-child { border-bottom: 0; }
      .oc-props > div > span:first-child { color: var(--os-ink-muted); }
      .oc-props strong { font-weight: 600; }
      .oc-form form { padding: 0.25rem 0.9rem 0.9rem; }
      .oc-actions { display: flex; gap: 0.4rem; margin-top: 0.75rem; flex-wrap: wrap; }
      .oc-muted { color: var(--os-ink-muted); font-size: 0.72rem; }
      .oc-empty { margin: 0; padding: 0.9rem; color: var(--os-ink-muted); font-size: 0.75rem; }
      .oc-pad { margin: 0; padding: 0.5rem 0.9rem 0; }
      .oc-hint { margin: 0.2rem 0 0; font-size: 0.68rem; color: var(--os-ink-muted); } .oc-hint code { margin-right: 0.25rem; }
      .oc-error { margin: 0.5rem 0.9rem 0; color: var(--os-danger, #da1e28); font-size: 0.72rem; }
      .oc-summary { margin: 0; padding: 0 0.9rem 0.9rem; font-size: 0.8rem; line-height: 1.5; }
      .oc-report-head { display: flex; align-items: center; gap: 0.5rem; padding: 0.75rem 0.9rem 0.4rem; }
      .oc-chips { display: flex; flex-wrap: wrap; gap: 0.3rem; padding: 0.6rem 0.9rem; }
      .oc-props .oc-chips { padding: 0; }
      .oc-wrap { overflow-wrap: anywhere; white-space: normal; }
      .oc-pre { max-height: 24rem; margin: 0; padding: 0.75rem 0.9rem; overflow: auto; font-size: 0.7rem; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--os-surface-1); border: 0; }
      .oc-findings { margin: 0.6rem 0 0.4rem 1.9rem; font-size: 0.75rem; }
      .oc-cell-link { margin: 0; padding: 0; min-height: 0; line-height: inherit; text-transform: none; }
      .oc-links { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 0.6rem; }
      .oc-link { display: grid; gap: 0.25rem; padding: 0.75rem 0.9rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); color: var(--os-ink); text-decoration: none; }
      .oc-link:hover { border-color: var(--os-accent); text-decoration: none; }
      .oc-link strong { font-size: 0.8rem; font-weight: 600; color: var(--os-accent); }
      .oc-link span { font-size: 0.7rem; color: var(--os-ink-muted); line-height: 1.45; }
      :host ::ng-deep clr-dg-row.oc-selected .datagrid-row-scrollable { background: var(--os-accent-subtle); }
      .label { margin: 0 0.2rem 0 0; }
      .oc-role-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: .7rem; }
      .oc-role-card { display: grid; align-content: start; gap: .4rem; padding: .85rem; border: 1px solid var(--os-hairline); border-top: 3px solid var(--os-accent); min-width: 0; }
      .oc-role-card p { margin: 0; min-height: 3rem; font-size: .72rem; color: var(--os-ink-muted); }
      .oc-role-card select { width: 100%; min-width: 0; padding: .35rem; background: var(--os-surface-1); color: var(--os-ink); border: 1px solid var(--os-hairline); }
      .oc-key-editor { margin: 0; }
      .oc-auth-status { display: flex; align-items: center; gap: .35rem; margin-bottom: .65rem; }
      .oc-profile-fields { margin: 0; padding: 0; border: 0; min-width: 0; }
      .oc-key-editor input:not([type='checkbox']) { width: min(100%, 28rem); }
      :host ::ng-deep .oc-key-editor .clr-control-container { width: 100%; }
      :host ::ng-deep .oc-key-editor clr-input-container .clr-input-wrapper,
      :host ::ng-deep .oc-key-editor clr-input-container .clr-input-group,
      :host ::ng-deep .oc-key-editor clr-password-container .clr-input-group { width: min(100%, 28rem); }
      :host ::ng-deep .oc-key-editor clr-input-container .clr-input { width: 100%; min-width: 0; box-sizing: border-box; }
      .oc-key-editor .oc-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); }
      .oc-key-editor .oc-hint, .oc-key-editor .oc-muted, .oc-key-editor .oc-error { overflow-wrap: anywhere; }
      .oc-table { margin: 0 !important; border: 0 !important; }
      .oc-table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
      .oc-table-scroll .oc-table { min-width: 640px; }
      .oc-table-scroll .oc-table td code { white-space: nowrap; }
      /* 본문이 좁아지면 2단 카드를 1단으로, 상태 레일은 3열로. */
      @container ocpage (max-width: 760px) {
        .oc-grid { grid-template-columns: minmax(0, 1fr); }
        .openclaw-page .manage-status-rail { grid-auto-flow: row; grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @container ocpage (max-width: 440px) {
        .openclaw-page .manage-status-rail { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      /* 카드가 좁으면 속성 표를 "라벨 위, 값 아래"로 쌓는다(세로 한 글자 줄바꿈 방지). */
      @container occard (max-width: 520px) {
        .oc-props > div, .oc-props.oc-props-narrow > div { grid-template-columns: minmax(0, 1fr); gap: 0.15rem; }
        .oc-props > div > * { justify-self: start; max-width: 100%; }
        .oc-props strong { overflow-wrap: anywhere; }
        .oc-fp { max-width: 100%; }
      }
    `,
  ],
})
export class AdminAgent {
  readonly auth = inject(AuthService);
  private readonly agent = inject(AgentService);
  private readonly chat = inject(AgentChatStore);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  readonly sections = OPENCLAW_SECTIONS;
  readonly section = signal<OpenClawSection>('overview');
  readonly meta = computed(() => OPENCLAW_SECTIONS.find((s) => s.id === this.section()) ?? OPENCLAW_SECTIONS[0]);
  readonly writes = computed(() => !['overview', 'version'].includes(this.section()));

  readonly overview = signal<AgentOverview | null>(null);
  readonly loadError = signal('');
  readonly loadedAt = signal('');
  readonly busy = signal(false);
  readonly message = signal<Notice | null>(null);
  readonly modelDialogOpen = signal(false);
  readonly stepUpOpen = signal(false);
  readonly stepUpBusy = signal(false);
  readonly stepUpState = signal<'idle' | 'loading' | 'ready' | 'missing' | 'error'>('idle');
  readonly stepUpLabel = signal('현재 세션 인증');
  readonly stepUpError = signal('');
  stepUpCode = '';
  private stepUpPending: StepUpPending | null = null;
  private pageEpoch = 0;
  private disposed = false;
  readonly presets = signal<Record<string, { api: string; baseUrl: string }>>({});
  readonly allowedHosts = signal<string[]>([]);
  readonly customEndpoints = signal<string[]>([]);
  readonly profilePresets = signal<Record<string, AgentProfilePreset>>({});
  readonly keyProfiles = computed(() => this.overview()?.keys?.profiles || []);
  readonly readyKeyCount = computed(() => this.keyProfiles().filter(p => p.configured).length);
  readonly keyRevision = computed(() => this.overview()?.keys?.revision ?? this.overview()?.policy.llm.revision ?? 0);
  readonly assignedRoleCount = computed(() => Object.entries(this.overview()?.keys?.routes || {}).filter(([r, id]) => r !== 'primary' && !!id).length);
  readonly modelRoles: ReadonlyArray<{ id: AgentModelPurpose; label: string; kind: AgentKeyProfile['kind']; description: string }> = [
    { id: 'primary', label: '기본 대화', kind: 'language', description: '사용자 대화와 운영 도구를 사용하는 기본 모델입니다.' },
    { id: 'coding', label: '코딩', kind: 'language', description: 'OpenClaw가 코드 작성·검토에 필요할 때 호출합니다. 코드를 실행하거나 파일을 변경하지 않습니다.' },
    { id: 'embedding', label: '임베딩', kind: 'embedding', description: '자체 서버 또는 외부 공급자에서 문서·검색어 벡터를 생성합니다. 미연결이면 기존 내부 모델을 유지하며 자체 서버의 연산 장치를 사용하지 않습니다.' },
    { id: 'judgment', label: '판단 (Jev 등)', kind: 'decision', description: 'Jev 또는 사용자 지정 모델로 근거·기준에 따른 분류·점수·참/거짓을 평가합니다. 실행 승인이 아닙니다.' },
    { id: 'utility', label: '보조 작업', kind: 'language', description: '제목·요약 등 짧은 내부 작업용 모델입니다. 제목 생성은 미연결·실패 시 기본 모델을 사용할 수 있습니다.' },
  ];
  modelRoutes: AgentModelRoutes = { primary: 'legacy', coding: null, embedding: null, judgment: null, utility: null };
  editingProfileId: string | null = null;
  profilePreset = 'openai';
  profileFallbacks = '';
  profileAllowedModels = '';
  keyForm: AgentProfileInput = { label: '', kind: 'language', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: '', authMode: 'api-key' };
  readonly tools = signal<AgentToolView | null>(null);
  readonly sessions = signal<AgentSessionSummary[]>([]);
  readonly proposals = signal<AgentProposalRow[]>([]);
  readonly audit = signal<AgentAuditRow[]>([]);
  readonly usage = signal<AgentUsage | null>(null);
  readonly approving = signal<AgentProposalRow | null>(null);
  readonly gw = signal<AgentGateways | null>(null);
  readonly skills = signal<AgentSkillsView | null>(null);
  readonly sys = signal<AgentSystemView | null>(null);
  readonly ver = signal<AgentVersionView | null>(null);
  readonly report = signal<AgentSystemReport | null>(null);
  readonly gwDetail = signal<AgentGatewayDetail | null>(null);
  readonly gwLogs = signal<{ pod: string | null; lines: string[]; dropped: number } | null>(null);
  readonly activityView = signal<'usage' | 'sessions' | 'proposals' | 'audit'>('usage');
  readonly activityViews = [
    { id: 'usage' as const, label: '사용량' },
    { id: 'sessions' as const, label: '세션' },
    { id: 'proposals' as const, label: '변경 제안' },
    { id: 'audit' as const, label: '감사' },
  ];
  readonly newline = String.fromCharCode(10);
  readonly presetNames = computed(() => Object.keys(this.presets()));
  /** Provider/model as persisted in agent_policy (not the unsaved form). */
  readonly savedLlm = computed(() => {
    const llm = this.overview()?.policy?.llm;
    return llm?.provider && llm?.model ? { provider: llm.provider, model: llm.model } : null;
  });
  readonly userRuntimes = computed(() => (this.overview()?.runtimes || []).filter((r) => r.name !== 'rcc-system-agent'));
  readonly userGateways = computed(() => (this.gw()?.runtimes || []).filter((r) => r.name !== 'rcc-system-agent'));
  readonly stoppedCount = computed(() => this.userGateways().filter((r) => r.replicas === 0).length);
  readonly enabledToolIds = computed(() => (this.gw()?.tools?.tools || []).filter((t) => t.enabled).map((t) => t.id));
  readonly isRunning = (r: { replicas: number; ready: number }) => r.replicas > 0 && r.ready > 0;

  readonly apis = ['openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai'];
  llm = { provider: 'openai', api: 'openai-responses', baseUrl: '', model: '', fallbacks: '', allowedModels: '' };
  apiKey = '';
  toolState: Record<string, boolean> = {};
  skillState: Record<string, boolean> = {};
  system = { enabled: false, intervalMinutes: 60, model: '' };
  policy = { enabled: true, defaultRetentionDays: 30, maxRetentionDays: 90, idleMinutes: 30 };
  reportRetentionDays = 90;
  approveReason = '';

  constructor() {
    this.route.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((data) => {
      this.pageEpoch++; this.cancelStepUp(true); this.busy.set(false);
      const next = (data['section'] as OpenClawSection) || 'overview';
      this.section.set(OPENCLAW_SECTIONS.some((s) => s.id === next) ? next : 'overview');
      this.apiKey = '';
      this.modelDialogOpen.set(false);
      this.message.set(null);
      this.gwDetail.set(null);
      this.gwLogs.set(null);
      this.report.set(null);
      void this.reload();
    });
    this.destroyRef.onDestroy(() => { this.disposed = true; this.pageEpoch++; this.cancelStepUp(true); this.apiKey = ''; });
    effect(() => {
      const subject = this.auth.subject();
      if (this.stepUpOpen() && this.stepUpPending && subject !== this.stepUpPending.subject) this.cancelStepUp(true);
    });
  }

  /** 현재 화면에 필요한 데이터만 조회한다. */
  async reload(): Promise<void> {
    const section = this.section();
    // 헤더/사이드바의 에이전트 상태(LLM 키 등)도 최신으로 맞춘다.
    void this.agent.probe(true);
    const jobs: Record<OpenClawSection, Array<() => Promise<unknown>>> = {
      overview: [() => this.loadOverview(), () => this.loadSystem(), () => this.loadGateways()],
      llm: [() => this.loadOverview(), () => this.loadModels()],
      gateways: [() => this.loadGateways()],
      system: [() => this.loadSystem()],
      skills: [() => this.loadTools()],
      activity: [
        async () => this.usage.set(await this.agent.usage(30)),
        async () => this.sessions.set(await this.agent.sessions('all')),
        async () => this.proposals.set(await this.agent.proposals('all')),
        async () => this.audit.set(await this.agent.audit(200)),
      ],
      retention: [() => this.loadOverview(), () => this.loadSystem()],
      version: [async () => this.ver.set(await this.agent.version())],
    };
    const results = await Promise.allSettled(jobs[section].map((job) => job()));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    this.loadError.set(failed ? this.describe(failed.reason) : '');
    this.loadedAt.set(new Date().toISOString());
  }

  private async loadOverview(): Promise<void> {
    const overview = await this.agent.overview();
    this.overview.set(overview);
    const p = overview.policy;
    this.policy = { enabled: p.enabled, defaultRetentionDays: p.defaultRetentionDays, maxRetentionDays: p.maxRetentionDays, idleMinutes: p.idleMinutes };
  }

  private async loadModels(): Promise<void> {
    const models = await this.agent.models();
    this.presets.set(models.presets);
    this.allowedHosts.set(models.allowedHosts);
    this.customEndpoints.set(models.customEndpoints || []);
    this.profilePresets.set(models.profilePresets || {});
    this.modelRoutes = { primary: 'legacy', coding: null, embedding: null, judgment: null, utility: null, ...models.current.routes };
    const current = models.current;
    const provider = current.provider || 'openai';
    this.llm = {
      provider,
      api: current.api || models.presets[provider]?.api || 'openai-responses',
      baseUrl: current.baseUrl || models.presets[provider]?.baseUrl || '',
      model: current.model || '',
      fallbacks: (current.fallbacks || []).join(', '),
      allowedModels: (current.allowedModels || []).join(', '),
    };
  }

  private async loadGateways(): Promise<void> {
    this.gw.set(await this.agent.gateways());
    const current = this.gwDetail()?.hash;
    if (current) this.gwDetail.set(await this.agent.gatewayDetail(current));
  }

  private async loadSystem(): Promise<void> {
    const y = await this.agent.system();
    this.sys.set(y);
    this.system = { enabled: y.enabled, intervalMinutes: y.intervalMinutes, model: y.model || '' };
    this.reportRetentionDays = y.reportRetentionDays;
  }

  private async loadTools(): Promise<void> {
    const [view, sk] = await Promise.all([this.agent.tools(), this.agent.skills()]);
    this.tools.set(view);
    this.toolState = Object.fromEntries(view.tools.map((t) => [t.id, t.enabled]));
    this.skills.set(sk);
    this.skillState = Object.fromEntries(sk.skills.map((x) => [x.name, x.enabled]));
  }

  /** Mirrors the backend check so a host outside AGENT_LLM_ALLOWED_HOSTS is explained before saving. */
  baseUrlProblem(): string {
    const raw = String(this.llm.baseUrl || '').trim();
    if (!raw) return 'Base URL을 입력하십시오.';
    let url: URL;
    try { url = new URL(raw); } catch { return 'Base URL은 https:// 로 시작하는 절대 주소여야 합니다.'; }
    if (url.protocol !== 'https:') return 'Base URL은 https여야 합니다.';
    const hosts = this.allowedHosts();
    if (hosts.length && !hosts.includes(url.hostname.toLowerCase())) {
      return `${url.hostname} 은(는) 허용 호스트(AGENT_LLM_ALLOWED_HOSTS)에 없습니다. 운영자가 rcc-cc1.yaml 허용 목록에 추가해야 합니다.`;
    }
    return '';
  }

  applyPreset(): void {
    const preset = this.presets()[this.llm.provider];
    if (preset) this.llm = { ...this.llm, api: preset.api, baseUrl: preset.baseUrl };
  }

  profilesFor(kind: AgentKeyProfile['kind']): AgentKeyProfile[] { return this.keyProfiles().filter(p => p.kind === kind); }
  kindLabel(kind: string): string { return kind === 'embedding' ? '임베딩' : kind === 'decision' ? '판단 전용' : '대화·코딩'; }
  roleLabel(role: AgentModelPurpose): string { return this.modelRoles.find(r => r.id === role)?.label || role; }
  roleStatus(role: AgentModelPurpose): string {
    const id = this.modelRoutes[role];
    if (id !== (this.overview()?.keys?.routes?.[role] ?? (role === 'primary' ? 'legacy' : null))) return '변경됨 · 저장 후 적용';
    if (!id) return role === 'embedding' ? '기존 내부 모델 사용' : '미연결';
    return this.keyProfiles().find(p => p.id === id)?.configured ? '연결됨 · 필요할 때 사용' : '연결됨 · 키 확인 필요';
  }
  profilePresetNames(): string[] { return Object.entries(this.profilePresets()).filter(([, p]) => p.kind === this.keyForm.kind).map(([id]) => id); }
  profileUrlProblem(): string {
    try {
      const url = new URL(this.keyForm.baseUrl);
      const custom = this.editingProfileId !== 'legacy' && this.keyForm.provider === 'openai-compatible';
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '서비스 주소는 인증 정보·검색 인수가 없는 http(s) 주소여야 합니다.';
      if (custom && (url.hostname === 'localhost' || /^(127\.|169\.254\.|0\.)/.test(url.hostname) || ['[::1]', '[::]'].includes(url.hostname))) return '서비스 주소에 로컬 루프백 또는 링크 로컬 주소는 사용할 수 없습니다.';
      if (!custom && (url.protocol !== 'https:' || url.port && url.port !== '443' || !this.allowedHosts().includes(url.hostname.toLowerCase()))) return '공급자의 공식 서비스 주소를 사용하거나 self-hosted 설정을 선택하십시오.';
      if (this.keyForm.authMode === 'none' && !custom) return '인증 없음은 자체 서버 설정에서만 사용할 수 있습니다.';
      if (this.keyForm.authMode === 'none' && this.keyForm.kind === 'language' && (this.keyForm.api !== 'openai-completions' || !this.localModelEndpoint(url.hostname))) return '인증 없는 대화·코딩·보조 모델은 내부 주소의 OpenAI 호환 대화 형식을 사용하십시오.';
      return '';
    } catch { return '서비스 주소를 입력하십시오.'; }
  }
  private localModelEndpoint(host: string): boolean {
    return host.endsWith('.local') || ['docker.orb.internal','host.docker.internal','host.orb.internal'].includes(host) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) && (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host));
  }
  newProfile(): void {
    if (this.busy()) return;
    this.resetProfile(); this.message.set(null); this.modelDialogOpen.set(true);
  }
  closeProfileModal(): void {
    if (this.busy() || !this.modelDialogOpen()) return;
    this.modelDialogOpen.set(false); this.resetProfile(); this.message.set(null);
  }
  private resetProfile(): void {
    this.editingProfileId = null; this.apiKey = ''; this.profilePreset = 'openai'; this.profileFallbacks = ''; this.profileAllowedModels = '';
    this.keyForm = { label: '', kind: 'language', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: '', authMode: 'api-key' };
  }
  changeProfileKind(): void {
    this.apiKey = ''; this.profileFallbacks = ''; this.profileAllowedModels = '';
    this.profilePreset = this.profilePresetNames()[0] || 'openai'; this.applyProfilePreset();
  }
  applyProfilePreset(): void {
    this.apiKey = '';
    const p = this.profilePresets()[this.profilePreset];
    if (p) this.keyForm = { label: this.keyForm.label, ...p, authMode: p.authMode || 'api-key' };
  }
  editProfile(p: AgentKeyProfile): void {
    if (this.busy()) return;
    this.message.set(null); this.modelDialogOpen.set(true);
    this.editingProfileId = p.id; this.apiKey = ''; this.profileFallbacks = p.fallbacks.join(', '); this.profileAllowedModels = (p.allowedModels || []).join(', ');
    this.profilePreset = Object.entries(this.profilePresets()).find(([, x]) => x.provider === p.provider && x.api === p.api)?.[0] || (p.kind === 'embedding' ? 'openai-compatible-embedding' : 'openai-compatible');
    this.keyForm = { label: p.label, kind: p.kind, provider: p.provider || 'openai', api: p.api || 'openai-responses', baseUrl: p.baseUrl || 'https://api.openai.com/v1', model: p.model || '', authMode: p.authMode || 'api-key' };
  }
  async saveProfile(): Promise<void> {
    if (this.busy() || !this.modelDialogOpen() || this.profileUrlProblem() || !this.keyForm.label.trim() || !this.keyForm.model.trim()) return;
    const key = this.apiKey.trim(); this.apiKey = '';
    const body = { ...this.keyForm, fallbacks: splitIds(this.profileFallbacks), ...(this.keyForm.kind === 'language' ? { allowedModels: splitIds(this.profileAllowedModels).length ? splitIds(this.profileAllowedModels) : null } : {}), ...(key ? { apiKey: key } : {}), expectedRevision: this.keyRevision() };
    const id = this.editingProfileId, epoch = this.pageEpoch;
    this.busy.set(true); this.message.set(null);
    try {
      const keys = await this.withStepUp(() => this.agent.saveKeyProfile(id, body), id ? '모델 설정 저장' : '모델 등록');
      if (epoch !== this.pageEpoch || this.disposed) return;
      this.overview.update(o => o ? { ...o, keys } : o);
      this.modelDialogOpen.set(false); this.resetProfile();
      this.message.set({ type: 'success', text: '모델 설정을 저장했습니다. 사용할 용도에 연결하면 필요한 작업에서 호출됩니다.' });
      await this.reload();
    } catch (error) { if (epoch === this.pageEpoch && !this.disposed) this.message.set({ type: error instanceof StepUpCancelled ? 'info' : 'danger', text: this.describe(error) }); }
    finally { if (epoch === this.pageEpoch) this.busy.set(false); }
  }
  async saveRoutes(): Promise<void> {
    const routes = { ...this.modelRoutes }, revision = this.keyRevision();
    await this.run('용도별 연결을 저장했습니다. 다음 작업부터 선택한 모델과 키를 사용합니다.', () => this.agent.saveModelRoutes(routes, revision), true, true, '용도 연결 저장');
  }
  async removeProfile(p: AgentKeyProfile): Promise<void> {
    const id = p.id, revision = this.keyRevision();
    await this.run('미연결 키를 삭제했습니다. 다른 키와 용도 연결은 유지됩니다.', () => this.agent.removeKeyProfile(id, revision), true, true, '모델 연결 삭제');
    if (!this.keyProfiles().some(x => x.id === this.editingProfileId)) { this.modelDialogOpen.set(false); this.resetProfile(); }
  }

  async saveModels(): Promise<void> {
    const body = {
      provider: this.llm.provider, api: this.llm.api, model: this.llm.model.trim(), baseUrl: this.llm.baseUrl.trim(),
      fallbacks: splitIds(this.llm.fallbacks),
      allowedModels: splitIds(this.llm.allowedModels).length ? splitIds(this.llm.allowedModels) : null,
    };
    await this.run('공급자와 모델을 저장했습니다. 이제 2단계에서 API 키를 저장하십시오.', () => this.agent.saveModels(body));
  }

  async saveKey(): Promise<void> {
    const key = this.apiKey;
    this.apiKey = '';
    await this.run('API 키를 저장했습니다. 화면에는 지문만 표시됩니다.', () => this.agent.saveKey(key.trim()));
  }

  async deleteKey(): Promise<void> {
    await this.run('API 키를 삭제했습니다. 대화는 "LLM 키 미설정" 상태가 됩니다.', () => this.agent.deleteKey());
  }

  async saveTools(): Promise<void> {
    const enabled = Object.entries(this.toolState).filter(([, on]) => on).map(([id]) => id);
    await this.run('도구 허용 목록을 저장했습니다.', () => this.agent.saveTools(enabled));
  }

  async saveSkills(): Promise<void> {
    const enabled = Object.entries(this.skillState).filter(([, on]) => on).map(([id]) => id);
    await this.run('스킬 허용 목록을 저장했습니다. 다음 대화부터 반영됩니다.', () => this.agent.saveSkills(enabled));
  }

  async saveSystem(): Promise<void> {
    const body = {
      enabled: this.system.enabled,
      intervalMinutes: Number(this.system.intervalMinutes),
      model: this.system.model.trim() || null,
    };
    await this.run('시스템 에이전트 설정을 저장했습니다.', () => this.agent.saveSystem(body));
  }

  async runSystemCheck(): Promise<void> {
    this.message.set({ type: 'info', text: '시스템 점검을 실행 중입니다. 보통 20–60초 걸립니다.' });
    await this.run('시스템 점검을 완료했습니다.', async () => this.report.set(await this.agent.runSystemCheck()));
  }

  async openReport(id: string): Promise<void> {
    try { this.report.set(await this.agent.systemReport(id)); } catch (error) { this.message.set({ type: 'danger', text: this.describe(error) }); }
  }

  async saveConfig(): Promise<void> {
    const body = {
      enabled: this.policy.enabled,
      defaultRetentionDays: Number(this.policy.defaultRetentionDays),
      maxRetentionDays: Number(this.policy.maxRetentionDays),
      idleMinutes: Number(this.policy.idleMinutes),
    };
    await this.run('정책을 저장했습니다.', () => this.agent.saveConfig(body));
  }

  async saveReportRetention(): Promise<void> {
    const days = Number(this.reportRetentionDays);
    await this.run('보고서 보관 기간을 저장했습니다.', () => this.agent.saveReportRetention(days));
  }

  async purgeNow(): Promise<void> {
    await this.run('', async () => {
      const result = await this.agent.purgeNow();
      this.message.set({ type: 'success', text: `만료 대화 ${result.sessionsDeleted}건(${result.usersAffected}명)을 삭제했습니다.` });
    }, false);
  }

  async openGateway(hash: string | null): Promise<void> {
    if (!hash) return;
    this.gwLogs.set(null);
    try { this.gwDetail.set(await this.agent.gatewayDetail(hash)); } catch (error) { this.message.set({ type: 'danger', text: this.describe(error) }); }
  }

  async loadGatewayLogs(hash: string): Promise<void> {
    await this.run('', async () => this.gwLogs.set(await this.agent.gatewayLogs(hash, 200)), false, false);
  }

  async gatewayAction(hash: string | null, action: 'start' | 'stop' | 'restart'): Promise<void> {
    if (!hash) return;
    const text = action === 'start' ? '게이트웨이를 시작했습니다(1 replica).' : action === 'stop' ? '게이트웨이를 중지했습니다(0 replica).' : '게이트웨이를 재시작했습니다.';
    await this.run(text, () => this.agent.adminRuntime(hash, action));
  }

  approve(p: AgentProposalRow): void {
    this.approveReason = '';
    this.approving.set(p);
  }

  async confirmApprove(): Promise<void> {
    const target = this.approving();
    if (!target) return;
    const reason = this.approveReason.trim();
    await this.run('승인을 기록했습니다.', async () => {
      await this.agent.approveProposal(target.id, reason);
      this.approving.set(null);
    });
  }

  pullUrl(p: AgentProposalRow): string | null {
    return safePullUrl(p.pull_url);
  }

  countOn(state: Record<string, boolean>): number {
    return Object.values(state).filter(Boolean).length;
  }

  stateLabel(state: string): string {
    return state === 'ready' ? '준비됨' : state === 'llm-key-missing' ? 'LLM 키 미설정' : state === 'disabled' ? '비활성' : state;
  }

  runtimeLabel(state: string | undefined | null): string {
    return ({ ready: '실행 중', starting: '시작 중', stopped: '중지', absent: '미생성', degraded: '저하', unknown: '알 수 없음' } as Record<string, string>)[state || ''] || state || '—';
  }

  reportLabel(status: string): string {
    return ({ ok: '정상', warn: '경고', critical: '위험', failed: '실패', running: '진행 중' } as Record<string, string>)[status] || status;
  }

  reportClass(status: string): string {
    return `label ${status === 'ok' ? 'label-success' : status === 'warn' ? 'label-warning' : status === 'running' ? 'label-info' : 'label-danger'}`;
  }

  actorLabel(kind: string): string {
    return ({ human: '사용자', agent: '에이전트', system: '시스템' } as Record<string, string>)[kind] || kind;
  }

  short(id: string | null | undefined): string {
    return id ? (id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id) : '—';
  }

  num(value: number | null | undefined): string {
    return Number(value || 0).toLocaleString();
  }

  fmt(value: string | null | undefined): string {
    return value ? new Date(value).toLocaleString() : '—';
  }

  /** "AI에게 물어보기" — 보고서 메타데이터(시각·상태·요약·발견 사항)만 문맥으로 내 대화 패널을 연다. */
  askAboutReport(r: AgentSystemReport): void {
    this.chat.ask(buildAskPrompt({
      kind: '시스템 점검 보고서',
      name: this.fmt(r.started_at),
      detail: [this.reportLabel(r.status), r.summary, ...(r.findings || []).slice(0, 5)].filter(Boolean).join(' · ').slice(0, 900),
      question: '이 점검 결과를 읽기 전용 도구로 다시 확인하고, 문제가 있으면 원인과 조치(필요하면 변경 제안)를 알려줘.',
    }));
  }

  private async run(success: string, action: () => Promise<unknown>, announce = true, reload = true, label = '요청한 작업'): Promise<void> {
    if (this.busy()) return;
    const epoch = this.pageEpoch;
    this.busy.set(true);
    try {
      await this.withStepUp(action, label);
      if (epoch !== this.pageEpoch || this.disposed) return;
      if (announce) this.message.set({ type: 'success', text: success });
      if (reload) await this.reload();
    } catch (error) {
      if (epoch === this.pageEpoch && !this.disposed) this.message.set({ type: error instanceof StepUpCancelled ? 'info' : 'danger', text: this.describe(error) });
    } finally {
      if (epoch === this.pageEpoch) this.busy.set(false);
    }
  }

  private isStepUpError(error: unknown): boolean {
    return error instanceof AgentApiError && error.status === 403 && (error.reason === 'mfa-required' || !error.reason && error.message === 'this agent administration action requires MFA assurance aal2');
  }
  private async withStepUp<T>(action: () => Promise<T>, label: string): Promise<T> {
    const epoch = this.pageEpoch, subject = this.auth.subject();
    try { return await action(); }
    catch (error) {
      if (!this.isStepUpError(error)) throw error;
      if (epoch !== this.pageEpoch || this.disposed || !subject || subject !== this.auth.subject()) throw new StepUpCancelled();
      // The server rejects this specific condition before applying the write.
      // Never replay permission failures, conflicts, timeouts or unknown effects.
      await this.requestStepUp(label);
      if (epoch !== this.pageEpoch || this.disposed || subject !== this.auth.subject() || this.auth.assurance() !== 'aal2') throw new StepUpCancelled();
      return action(); // At most one authenticated retry; another denial is shown.
    }
  }
  private requestStepUp(label: string): Promise<void> {
    if (this.stepUpPending) return Promise.reject(new StepUpCancelled());
    return new Promise((resolve, reject) => {
      this.stepUpPending = { subject: this.auth.subject(), epoch: this.pageEpoch, resolve, reject };
      this.stepUpCode = ''; this.stepUpError.set(''); this.stepUpLabel.set(label); this.stepUpOpen.set(true);
      void this.loadStepUpFactor();
    });
  }
  authenticateNow(): void {
    const epoch = this.pageEpoch;
    void this.requestStepUp('현재 세션 인증').then(() => {
      if (epoch === this.pageEpoch && !this.disposed) this.message.set({ type: 'success', text: '현재 세션의 추가 인증을 완료했습니다.' });
    }).catch(() => {});
  }
  async loadStepUpFactor(): Promise<void> {
    const pending = this.stepUpPending;
    if (!pending || !this.stepUpOpen() || this.stepUpBusy()) return;
    this.stepUpState.set('loading'); this.stepUpError.set('');
    try {
      const ready = await this.auth.hasVerifiedTotp();
      if (pending === this.stepUpPending) this.stepUpState.set(ready ? 'ready' : 'missing');
    } catch { if (pending === this.stepUpPending) this.stepUpState.set('error'); }
  }
  validStepUpCode(): boolean { return /^\d{6}$/.test(this.stepUpCode); }
  cancelStepUp(force = false): void {
    if (!this.stepUpOpen() || !force && this.stepUpBusy()) return;
    const pending = this.stepUpPending; this.stepUpPending = null;
    this.stepUpOpen.set(false); this.stepUpCode = ''; this.stepUpError.set(''); this.stepUpState.set('idle'); this.stepUpBusy.set(false);
    pending?.reject(new StepUpCancelled());
  }
  async verifyStepUp(): Promise<void> {
    const pending = this.stepUpPending;
    if (!pending || this.stepUpBusy() || this.stepUpState() !== 'ready' || !this.validStepUpCode()) return;
    const code = this.stepUpCode; this.stepUpCode = ''; this.stepUpBusy.set(true); this.stepUpError.set('');
    try {
      await this.auth.stepUpWithTotp(code);
      if (pending !== this.stepUpPending) return;
      if (pending.epoch !== this.pageEpoch || pending.subject !== this.auth.subject() || this.auth.assurance() !== 'aal2') { this.cancelStepUp(true); return; }
      this.stepUpPending = null; this.stepUpOpen.set(false); this.stepUpState.set('idle');
      pending.resolve();
    } catch { if (pending === this.stepUpPending) this.stepUpError.set('추가 인증을 완료하지 못했습니다. 인증 앱의 현재 코드를 확인해 다시 입력하십시오.'); }
    finally { if (!this.stepUpPending || this.stepUpPending === pending) this.stepUpBusy.set(false); }
  }

  private describe(error: unknown): string {
    if (error instanceof StepUpCancelled) return '추가 인증을 취소했습니다. 요청한 변경은 저장하지 않았습니다.';
    if (error instanceof AgentApiError) {
      if (this.isStepUpError(error)) return '서버가 추가 인증 상태를 확인하지 못했습니다. 다시 인증한 뒤 저장하십시오.';
      if (error.status === 403) return '이 작업을 수행할 권한이 없습니다.';
      if (error.status === 409 && /configure the LLM provider/.test(error.message)) return '먼저 1단계에서 공급자와 모델을 저장하십시오. 저장된 공급자가 없어 API 키를 저장할 수 없습니다.';
      if (error.status === 409 && /key settings changed/.test(error.message)) return '다른 작업에서 키 설정이 변경되었습니다. 새로고침 후 다시 저장하십시오.';
      if (error.status === 409 && /credential destination/.test(error.message)) return '공급자나 서비스 주소를 바꾸려면 새 키를 입력하십시오.';
      if (error.status === 409 && /unassign this key/.test(error.message)) return '연결된 용도를 해제한 후 키 종류를 바꾸거나 삭제하십시오.';
      if (error.status === 409 && /credential is missing or changed/.test(error.message)) return '선택한 키를 확인할 수 없습니다. 키를 다시 등록한 후 연결하십시오.';
      if (error.status === 400 && /AGENT_LLM_ALLOWED_HOSTS/.test(error.message)) return `공급자·모델을 저장하지 못했습니다. Base URL 호스트가 허용 목록에 없습니다: ${error.message}`;
      if (error.status === 400) return `입력값을 확인하십시오: ${error.message}`;
      if (error.status === 503) return `AI 에이전트 평면이 이 제어센터에 구성되지 않았습니다: ${error.message}`;
      return `${error.status}: ${error.message}`;
    }
    return (error as Error)?.message || String(error);
  }
}
