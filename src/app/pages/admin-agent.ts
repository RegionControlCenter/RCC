import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../core/auth.service';
import {
  AgentApiError,
  AgentAuditRow,
  AgentGatewayDetail,
  AgentSkillsView,
  AgentSystemReport,
  AgentSystemView,
  AgentGateways,
  AgentOverview,
  AgentProposalRow,
  AgentService,
  AgentSessionSummary,
  AgentToolView,
  AgentUsage,
  safePullUrl,
} from '../core/agent.service';
import { OsPageHeader } from '../os/os-page-header';

type AgentTab = 'overview' | 'llm' | 'gateways' | 'system' | 'tools' | 'sessions' | 'proposals' | 'audit' | 'usage' | 'retention';

/**
 * RCC AI 에이전트 관리 (/manage/agent).
 *
 * - LLM API 키는 쓰기 전용: 입력 후 저장하면 Kubernetes Secret으로만 기록되고, API는 지문(fingerprint)만 돌려준다.
 * - 설정 변경(공급자/모델/키/도구/정책/런타임)은 console.agent.admin + AAL2가 필요하다.
 * - 다른 사용자의 대화 내용은 관리자에게도 보이지 않는다(세션 메타데이터만).
 */
@Component({
  selector: 'os-admin-agent',
  imports: [ClarityModule, FormsModule, JsonPipe, RouterLink, OsPageHeader],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="os-page">
      <os-page-header title="AI 에이전트" tag="Platform Control · OpenClaw per-user runtime" />
      <p class="os-sub">
        사용자마다 격리된 OpenClaw 런타임이 읽기 전용 Kubernetes 도구로 근거를 수집하고, 변경은 Gitea 변경 통제 PR로만 제안합니다.
        직접 Kubernetes 쓰기·노드 작업·셸·브라우저·웹 도구는 제공되지 않습니다.
      </p>

      @if (auth.assurance() !== 'aal2') {
        <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
          <clr-alert-item>
            <span class="alert-text">설정 변경에는 현재 세션의 MFA(AAL2) 추가 인증이 필요합니다. <a routerLink="/me" [queryParams]="{ tab: 'security' }">내 정보 · 보안</a>에서 인증하세요.</span>
          </clr-alert-item>
        </clr-alert>
      }
      @if (message(); as m) {
        <clr-alert [clrAlertType]="m.type" [clrAlertClosable]="true" (clrAlertClosedChange)="message.set(null)">
          <clr-alert-item><span class="alert-text">{{ m.text }}</span></clr-alert-item>
        </clr-alert>
      }

      @if (overview(); as o) {
        <section class="manage-status-rail" aria-label="AI 에이전트 상태">
          <div><span>Agent plane</span><strong [class.ok]="o.configured">{{ o.configured ? '구성됨' : '미구성' }}</strong><small>{{ o.namespace }}</small></div>
          <div><span>LLM</span><strong [class.ok]="o.state === 'ready'">{{ stateLabel(o.state) }}</strong><small>{{ o.policy.llm.provider || '공급자 미설정' }} · {{ o.policy.llm.model || '모델 미설정' }}</small></div>
          <div><span>API 키</span><strong [class.ok]="o.keys.configured">{{ o.keys.configured ? '설정됨' : 'LLM 키 미설정' }}</strong><small>{{ o.keys.fingerprint || '지문 없음' }}</small></div>
          <div><span>런타임</span><strong>{{ activeRuntimes() }} / {{ o.runtimes.length }}</strong><small>실행 중 / 사용자별 배포</small></div>
          <div><span>보관</span><strong>{{ o.policy.defaultRetentionDays }}일</strong><small>최대 {{ o.policy.maxRetentionDays }}일</small></div>
        </section>
      } @else if (loadError()) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">{{ loadError() }}</span></clr-alert-item>
        </clr-alert>
        <button class="btn btn-sm btn-outline" (click)="load()">다시 시도</button>
      }

      <clr-tabs>
        <clr-tab>
          <button clrTabLink (click)="select('overview')">개요</button>
          <clr-tab-content *clrIfActive="tab() === 'overview'">
            @if (overview(); as o) {
              @if (o.runtimeError) {
                <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
                  <clr-alert-item><span class="alert-text">런타임 목록을 읽지 못했습니다: {{ o.runtimeError }}</span></clr-alert-item>
                </clr-alert>
              }
              <clr-datagrid>
                <clr-dg-column>런타임</clr-dg-column>
                <clr-dg-column>사용자</clr-dg-column>
                <clr-dg-column>상태</clr-dg-column>
                <clr-dg-column>최근 활동</clr-dg-column>
                <clr-dg-column>작업</clr-dg-column>
                @for (r of o.runtimes; track r.name) {
                  <clr-dg-row>
                    <clr-dg-cell><code>{{ r.name }}</code></clr-dg-cell>
                    <clr-dg-cell><code>{{ r.userId || '—' }}</code></clr-dg-cell>
                    <clr-dg-cell>
                      <span class="label" [class.label-success]="r.ready > 0">{{ r.replicas === 0 ? '유휴(0)' : r.ready > 0 ? '실행 중' : '시작 중' }}</span>
                      @if (r.busy) { <span class="label label-info">대화 중</span> }
                    </clr-dg-cell>
                    <clr-dg-cell>{{ fmt(r.lastActiveAt) }}</clr-dg-cell>
                    <clr-dg-cell>
                      <button class="btn btn-sm btn-link" [disabled]="busy() || !r.hash || r.replicas === 0" (click)="runtimeAction(r.hash, 'stop')">중지</button>
                      <button class="btn btn-sm btn-link btn-danger" [disabled]="busy() || !r.hash" (click)="runtimeAction(r.hash, 'delete')">삭제</button>
                    </clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>아직 생성된 사용자 런타임이 없습니다. 사용자가 첫 대화를 시작하면 생성됩니다.</clr-dg-placeholder>
              </clr-datagrid>
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('llm')">LLM · API 키</button>
          <clr-tab-content *clrIfActive="tab() === 'llm'">
            <p class="p7">순서: <strong>① 공급자·모델 저장</strong> → <strong>② API 키 저장</strong>. 키는 저장된 공급자에 묶이므로 공급자·모델을 먼저 저장해야 합니다.</p>
            @if (llmMessage(); as m) {
              <div class="alert alert-sm" [class.alert-success]="m.type === 'success'" [class.alert-danger]="m.type === 'danger'" role="alert">
                <div class="alert-items"><div class="alert-item static"><span class="alert-text">{{ m.text }}</span></div></div>
              </div>
            }
            <h3>1. 공급자와 모델 @if (savedLlm(); as s) { <span class="label label-success">저장됨: {{ s.provider }} · {{ s.model }}</span> } @else { <span class="label label-warning">미저장</span> }</h3>
            <form clrForm clrLayout="vertical" (ngSubmit)="saveModels()">
              <clr-select-container>
                <label>공급자</label>
                <select clrSelect name="provider" [(ngModel)]="llm.provider" (ngModelChange)="applyPreset()">
                  @for (name of presetNames(); track name) { <option [value]="name">{{ name }}</option> }
                </select>
              </clr-select-container>
              <clr-input-container>
                <label>Base URL (https, 허용 목록)</label>
                <input clrInput name="baseUrl" [(ngModel)]="llm.baseUrl" placeholder="https://api.example.com/v1">
                <clr-control-helper>허용 호스트: {{ allowedHosts().join(', ') || '—' }}</clr-control-helper>
                @if (baseUrlProblem(); as problem) { <clr-control-error>{{ problem }}</clr-control-error> }
              </clr-input-container>
              <clr-select-container>
                <label>API 형식</label>
                <select clrSelect name="api" [(ngModel)]="llm.api">
                  @for (api of apis; track api) { <option [value]="api">{{ api }}</option> }
                </select>
              </clr-select-container>
              <clr-input-container>
                <label>모델</label>
                <input clrInput name="model" [(ngModel)]="llm.model" placeholder="예: gpt-5.1, claude-sonnet-4.5" required>
              </clr-input-container>
              <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy() || !llm.model.trim() || !!baseUrlProblem()">공급자·모델 저장</button>
              @if (baseUrlProblem(); as problem) { <p class="p7 text-danger">{{ problem }}</p> }
            </form>

            <h3>2. API 키</h3>
            @if (!savedLlm()) {
              <div class="alert alert-warning alert-sm" role="alert"><div class="alert-items"><div class="alert-item static"><span class="alert-text">먼저 1단계에서 공급자와 모델을 저장하십시오. 저장 전에는 API 키를 저장할 수 없습니다.</span></div></div></div>
            }
            @if (overview()?.keys; as k) {
              <dl class="kv-list">
                <div><dt>상태</dt><dd><span class="label" [class.label-success]="k.configured" [class.label-warning]="!k.configured">{{ k.configured ? '설정됨' : 'LLM 키 미설정' }}</span></dd></div>
                <div><dt>지문</dt><dd><code>{{ k.fingerprint || '—' }}</code></dd></div>
                <div><dt>Secret</dt><dd>{{ k.secretPresent ? 'polyon-agent-llm 존재' : '없음' }}</dd></div>
                <div><dt>마지막 변경</dt><dd>{{ fmt(k.updatedAt) }}</dd></div>
              </dl>
            }
            <form clrForm clrLayout="vertical" (ngSubmit)="saveKey()" autocomplete="off">
              <clr-password-container>
                <label>새 API 키 (쓰기 전용)</label>
                <input clrPassword name="apiKey" [(ngModel)]="apiKey" autocomplete="new-password" spellcheck="false" [disabled]="!savedLlm()">
                <clr-control-helper>저장 후 키 원문은 다시 표시되지 않으며, 지문만 확인할 수 있습니다. 교체 시 새 키를 입력하면 실행 중 런타임이 다음 대화에서 갱신됩니다.</clr-control-helper>
              </clr-password-container>
              <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy() || !savedLlm() || apiKey.trim().length < 16">키 저장/교체</button>
              <button class="btn btn-sm btn-danger-outline" type="button" [disabled]="busy() || !overview()?.keys?.fingerprint" (click)="deleteKey()">키 삭제</button>
            </form>
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('gateways')">게이트웨이</button>
          <clr-tab-content *clrIfActive="tab() === 'gateways'">
            <p class="os-sub">사용자별 OpenClaw 게이트웨이(네임스페이스 {{ gw()?.namespace || '—' }}). 사용자는 해시로만 표시하며 대화 내용은 이 화면에 나타나지 않습니다.
              로그는 토큰·키·이메일·UUID를 가리고 대화 본문이 담긴 줄은 제외합니다.</p>
            @if (gw(); as g) {
              <div class="gw-summary">
                <span>MCP(rcc-ops-mcp): <span class="label" [class.label-success]="g.mcp.state === 'ready'" [class.label-danger]="g.mcp.state !== 'ready'">{{ g.mcp.state }}</span>
                  @if (g.mcp.ready !== undefined) { {{ g.mcp.ready }}/{{ g.mcp.replicas }} }</span>
                <span>허용 도구: @for (t of g.tools?.tools || []; track t.id) { @if (t.enabled) { <code>{{ t.id }}</code> } }</span>
                <button class="btn btn-sm btn-link" (click)="select('gateways')" [disabled]="busy()">새로고침</button>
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
                @for (r of g.runtimes; track r.name) {
                  <clr-dg-row [class.gw-selected]="gwDetail()?.hash === r.hash">
                    <clr-dg-cell><button class="btn btn-sm btn-link" (click)="openGateway(r.hash)" [disabled]="!r.hash"><code>{{ r.name }}</code></button></clr-dg-cell>
                    <clr-dg-cell>
                      <span class="label" [class.label-success]="r.ready > 0">{{ r.replicas === 0 ? '중지(0)' : r.ready > 0 ? '실행 중' : '시작 중' }}</span>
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
                <clr-dg-placeholder>아직 생성된 사용자 게이트웨이가 없습니다. 사용자가 첫 대화를 시작하면 생성됩니다.</clr-dg-placeholder>
              </clr-datagrid>
            }
            @if (gwDetail(); as d) {
              <h3>{{ d.name }} <small class="os-sub">{{ d.state }} · {{ d.ready }}/{{ d.replicas }}</small></h3>
              <div class="gw-grid">
                <div><strong>이미지</strong><div><code>{{ d.image || '—' }}</code></div></div>
                <div><strong>리소스</strong><div>요청 {{ d.resources?.requests?.['cpu'] || '—' }} / {{ d.resources?.requests?.['memory'] || '—' }} · 한도 {{ d.resources?.limits?.['cpu'] || '—' }} / {{ d.resources?.limits?.['memory'] || '—' }}</div></div>
                <div><strong>config digest</strong><div><code>{{ d.configDigest || '—' }}</code></div></div>
                <div><strong>생성</strong><div>{{ fmt(d.createdAt || null) }}</div></div>
              </div>
              <h4>Pod</h4>
              <ul class="list-unstyled">
                @for (p of d.pods; track p.name) {
                  <li><code>{{ p.name }}</code> {{ p.phase }} · {{ p.ready ? 'Ready' : 'NotReady' }} · 재시작 {{ p.restarts }} · {{ fmt(p.startedAt) }}</li>
                } @empty { <li class="os-sub">실행 중인 Pod가 없습니다.</li> }
              </ul>
              <h4>허용 도구 · MCP</h4>
              <div>@for (t of d.allowedTools || []; track t) { <code>{{ t }}</code> } @empty { <span class="os-sub">없음</span> }</div>
              @for (m of d.mcp || []; track m.id) {
                <div class="os-sub">{{ m.id }} · {{ m.enabled ? '사용' : '중지' }} · {{ m.url }} · include {{ m.include.join(', ') }}</div>
              }
              <h4>정리된 설정 <small class="os-sub">(비밀값 제거)</small></h4>
              <pre class="gw-pre">{{ d.config | json }}</pre>
              <h4>최근 로그 <small class="os-sub">(마스킹, 최대 200줄, MFA 필요)</small></h4>
              <button class="btn btn-sm btn-outline" (click)="loadGatewayLogs(d.hash)" [disabled]="busy()">로그 불러오기</button>
              @if (gwLogs(); as l) {
                <div class="os-sub">{{ l.pod || 'Pod 없음' }} · {{ l.lines.length }}줄 표시 · 대화 본문 포함으로 제외 {{ l.dropped }}줄</div>
                <pre class="gw-pre">{{ l.lines.join(newline) }}</pre>
              }
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('system')">시스템 에이전트</button>
          <clr-tab-content *clrIfActive="tab() === 'system'">
            <p class="os-sub">상시 실행되는 RCC 시스템 에이전트(rcc-system-agent)가 읽기 전용 도구로 주기 점검을 하고 결과를 보고서로 저장합니다. 경고 이상이면 RCC 알림으로 표시됩니다. 변경 제안 권한은 없습니다.</p>
            @if (sys(); as y) {
              <div class="gw-grid">
                <div><strong>상태</strong><div>
                  <span class="label" [class.label-success]="y.enabled" >{{ y.enabled ? '사용' : '중지' }}</span>
                  <span class="label" [class.label-success]="y.runtime?.state === 'ready'">{{ y.runtime?.state || '—' }}</span>
                  @if (y.running) { <span class="label label-info">점검 중</span> }
                </div></div>
                <div><strong>모델</strong><div>{{ y.effectiveModel || '—' }}</div></div>
                <div><strong>도구</strong><div>@for (t of y.tools; track t) { <code>{{ t }}</code> }</div></div>
                <div><strong>스킬</strong><div>{{ y.skills.length }}개</div></div>
              </div>
              <form clrForm clrLayout="horizontal" (ngSubmit)="saveSystem()">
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
                  <clr-control-helper>15–1440분</clr-control-helper>
                </clr-input-container>
                <clr-input-container>
                  <label>모델(비우면 LLM 기본값)</label>
                  <input clrInput name="sys-model" [(ngModel)]="system.model" [placeholder]="y.llmModel || ''">
                </clr-input-container>
                <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">저장</button>
                <button class="btn btn-sm btn-outline" type="button" [disabled]="busy() || y.running" (click)="runSystemCheck()">지금 점검</button>
              </form>
              <h3>최근 보고서</h3>
              <clr-datagrid>
                <clr-dg-column>시작</clr-dg-column>
                <clr-dg-column>구분</clr-dg-column>
                <clr-dg-column>판정</clr-dg-column>
                <clr-dg-column>요약</clr-dg-column>
                <clr-dg-column>도구 호출</clr-dg-column>
                @for (r of y.reports; track r.id) {
                  <clr-dg-row>
                    <clr-dg-cell><button class="btn btn-sm btn-link" (click)="openReport(r.id)">{{ fmt(r.started_at) }}</button></clr-dg-cell>
                    <clr-dg-cell>{{ r.trigger === 'schedule' ? '예약' : '수동' }}</clr-dg-cell>
                    <clr-dg-cell><span class="label" [class.label-success]="r.status === 'ok'" [class.label-warning]="r.status === 'warn'" [class.label-danger]="r.status === 'critical' || r.status === 'failed'">{{ reportLabel(r.status) }}</span>@if (r.notified) { <span class="label label-info">알림</span> }</clr-dg-cell>
                    <clr-dg-cell>{{ r.summary }}</clr-dg-cell>
                    <clr-dg-cell>{{ r.tool_calls }}</clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>아직 보고서가 없습니다.</clr-dg-placeholder>
              </clr-datagrid>
              @if (report(); as rp) {
                <h4>보고서 {{ fmt(rp.started_at) }} · {{ reportLabel(rp.status) }}</h4>
                <ul>@for (f of rp.findings; track $index) { <li>{{ f }}</li> }</ul>
                <pre class="gw-pre">{{ rp.report }}</pre>
              }
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('tools')">스킬·도구</button>
          <clr-tab-content *clrIfActive="tab() === 'tools'">
            @if (tools(); as t) {
              <p class="os-sub">허용 목록에 있는 rcc-ops MCP 도구만 에이전트가 볼 수 있습니다. 아래 항목은 항상 차단됩니다: {{ t.deniedAlways.join(', ') }}</p>
              <form clrForm clrLayout="vertical" (ngSubmit)="saveTools()">
                <clr-checkbox-container>
                  <label>활성 도구</label>
                  @for (tool of t.tools; track tool.id) {
                    <clr-checkbox-wrapper>
                      <input type="checkbox" clrCheckbox [name]="'tool-' + tool.id" [(ngModel)]="toolState[tool.id]">
                      <label>{{ tool.title }} <code>{{ tool.id }}</code> <span class="label" [class.label-purple]="tool.kind === 'proposal'">{{ tool.kind === 'proposal' ? 'PR 제안' : '읽기' }}</span></label>
                    </clr-checkbox-wrapper>
                  }
                </clr-checkbox-container>
                <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">도구 저장</button>
              </form>
            }
            @if (skills(); as sk) {
              <h3>RCC 운영 스킬</h3>
              <p class="os-sub">저장소에서 버전 관리되는 스킬 팩({{ sk.digest }})이 {{ sk.mount }}로 게이트웨이에 마운트됩니다. 켠 스킬만 에이전트가 볼 수 있습니다(변경은 다음 대화부터 반영).</p>
              <form clrForm clrLayout="vertical" (ngSubmit)="saveSkills()">
                <clr-checkbox-container>
                  <label>활성 스킬</label>
                  @for (skill of sk.skills; track skill.name) {
                    <clr-checkbox-wrapper>
                      <input type="checkbox" clrCheckbox [name]="'skill-' + skill.name" [(ngModel)]="skillState[skill.name]">
                      <label><code>{{ skill.name }}</code> <span class="label">v{{ skill.version }}</span> {{ skill.description }}</label>
                    </clr-checkbox-wrapper>
                  }
                </clr-checkbox-container>
                <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">스킬 저장</button>
              </form>
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('sessions')">세션</button>
          <clr-tab-content *clrIfActive="tab() === 'sessions'">
            <p class="os-sub">관리자에게는 메타데이터만 표시됩니다. 대화 제목과 내용은 본인만 볼 수 있습니다.</p>
            <clr-datagrid>
              <clr-dg-column>세션</clr-dg-column><clr-dg-column>사용자</clr-dg-column><clr-dg-column>메시지</clr-dg-column><clr-dg-column>생성</clr-dg-column><clr-dg-column>최근</clr-dg-column>
              @for (s of sessions(); track s.id) {
                <clr-dg-row>
                  <clr-dg-cell><code>{{ s.id }}</code></clr-dg-cell><clr-dg-cell><code>{{ s.user_id }}</code></clr-dg-cell>
                  <clr-dg-cell>{{ s.message_count }}</clr-dg-cell><clr-dg-cell>{{ fmt(s.created_at) }}</clr-dg-cell><clr-dg-cell>{{ fmt(s.last_message_at) }}</clr-dg-cell>
                </clr-dg-row>
              }
              <clr-dg-placeholder>세션이 없습니다</clr-dg-placeholder>
            </clr-datagrid>
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('proposals')">제안</button>
          <clr-tab-content *clrIfActive="tab() === 'proposals'">
            <p class="os-sub">에이전트 제안은 Gitea PR입니다. 제안자와 다른 승인자가 사유와 함께 승인해야 하며(2인 승인), 병합 후 기존 reconciler가 반영합니다.</p>
            <clr-datagrid>
              <clr-dg-column>제목</clr-dg-column><clr-dg-column>대상</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>PR</clr-dg-column><clr-dg-column>생성</clr-dg-column><clr-dg-column>승인</clr-dg-column>
              @for (p of proposals(); track p.id) {
                <clr-dg-row>
                  <clr-dg-cell>{{ p.title }}</clr-dg-cell>
                  <clr-dg-cell><code>{{ p.operation }}</code> {{ p.kind }}/{{ p.namespace }}/{{ p.name }}</clr-dg-cell>
                  <clr-dg-cell><span class="label">{{ p.status }}</span> @if (p.error) { <small>{{ p.error }}</small> }</clr-dg-cell>
                  <clr-dg-cell>@if (pullUrl(p); as url) { <a [href]="url" target="_blank" rel="noopener noreferrer">#{{ p.pull_number }}</a> } @else { — }</clr-dg-cell>
                  <clr-dg-cell>{{ fmt(p.created_at) }}</clr-dg-cell>
                  <clr-dg-cell>
                    <button class="btn btn-sm btn-link" [disabled]="busy() || p.status !== 'proposed' || !p.change_request_id" (click)="approve(p)">승인</button>
                  </clr-dg-cell>
                </clr-dg-row>
              }
              <clr-dg-placeholder>제안이 없습니다</clr-dg-placeholder>
            </clr-datagrid>
            @if (approving(); as target) {
              <form clrForm clrLayout="vertical" (ngSubmit)="confirmApprove()">
                <clr-textarea-container>
                  <label>승인 사유 ({{ target.title }})</label>
                  <textarea clrTextarea name="approve-reason" [(ngModel)]="approveReason" rows="2" minlength="8"></textarea>
                </clr-textarea-container>
                <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy() || approveReason.trim().length < 8">승인</button>
                <button class="btn btn-sm btn-outline" type="button" (click)="approving.set(null)">취소</button>
              </form>
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('audit')">감사</button>
          <clr-tab-content *clrIfActive="tab() === 'audit'">
            <clr-datagrid>
              <clr-dg-column>시각</clr-dg-column><clr-dg-column>주체</clr-dg-column><clr-dg-column>동작</clr-dg-column><clr-dg-column>대상</clr-dg-column><clr-dg-column>결과</clr-dg-column>
              @for (a of audit(); track a.id) {
                <clr-dg-row>
                  <clr-dg-cell>{{ fmt(a.at) }}</clr-dg-cell><clr-dg-cell>{{ a.actor_kind }} <code>{{ a.actor_id || '—' }}</code></clr-dg-cell>
                  <clr-dg-cell><code>{{ a.action }}</code></clr-dg-cell><clr-dg-cell>{{ a.target }}</clr-dg-cell><clr-dg-cell><span class="label">{{ a.result }}</span></clr-dg-cell>
                </clr-dg-row>
              }
              <clr-dg-placeholder>감사 기록이 없습니다</clr-dg-placeholder>
            </clr-datagrid>
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('usage')">사용량</button>
          <clr-tab-content *clrIfActive="tab() === 'usage'">
            @if (usage(); as u) {
              <section class="manage-status-rail" aria-label="사용량 요약">
                <div><span>기간</span><strong>{{ u.days }}일</strong><small>{{ u.scope === 'all' ? '전체 사용자' : '본인' }}</small></div>
                <div><span>대화 턴</span><strong>{{ u.totals.turns }}</strong><small>완료된 요청</small></div>
                <div><span>입력 토큰</span><strong>{{ u.totals.inputTokens }}</strong><small>input</small></div>
                <div><span>출력 토큰</span><strong>{{ u.totals.outputTokens }}</strong><small>output</small></div>
              </section>
              <clr-datagrid>
                <clr-dg-column>사용자</clr-dg-column><clr-dg-column>턴</clr-dg-column><clr-dg-column>입력</clr-dg-column><clr-dg-column>출력</clr-dg-column><clr-dg-column>합계</clr-dg-column>
                @for (row of u.users; track row.userId) {
                  <clr-dg-row>
                    <clr-dg-cell><code>{{ row.userId }}</code></clr-dg-cell><clr-dg-cell>{{ row.turns }}</clr-dg-cell><clr-dg-cell>{{ row.inputTokens }}</clr-dg-cell><clr-dg-cell>{{ row.outputTokens }}</clr-dg-cell><clr-dg-cell>{{ row.totalTokens }}</clr-dg-cell>
                  </clr-dg-row>
                }
                <clr-dg-placeholder>사용량이 없습니다</clr-dg-placeholder>
              </clr-datagrid>
            }
          </clr-tab-content>
        </clr-tab>

        <clr-tab>
          <button clrTabLink (click)="select('retention')">보관·정책</button>
          <clr-tab-content *clrIfActive="tab() === 'retention'">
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
                <clr-control-helper>사용자는 /me 에서 이 값 이하로만 설정할 수 있습니다. 매시간 예약 정리가 만료 대화를 삭제합니다.</clr-control-helper>
              </clr-input-container>
              <clr-input-container>
                <label>유휴 런타임 축소(분)</label>
                <input clrInput type="number" name="idleMinutes" min="5" max="1440" [(ngModel)]="policy.idleMinutes">
              </clr-input-container>
              <button class="btn btn-sm btn-primary" type="submit" [disabled]="busy()">정책 저장</button>
              <button class="btn btn-sm btn-outline" type="button" [disabled]="busy()" (click)="purgeNow()">지금 만료 대화 정리</button>
            </form>
          </clr-tab-content>
        </clr-tab>
      </clr-tabs>
    </div>
  `,
  styles: [
    `
      .os-sub { color: var(--os-muted); font-size: 0.75rem; margin: 0 0 0.8rem; }
      h3 { margin-top: 1rem; }
      .gw-summary { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; font-size: 0.75rem; }
      .gw-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0.6rem; font-size: 0.75rem; }
      .gw-pre { max-height: 22rem; overflow: auto; font-size: 0.7rem; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--os-surface-1); padding: 0.5rem; }
    `,
  ],
})
export class AdminAgent {
  readonly auth = inject(AuthService);
  private readonly agent = inject(AgentService);

  readonly tab = signal<AgentTab>('overview');
  readonly overview = signal<AgentOverview | null>(null);
  readonly loadError = signal('');
  readonly busy = signal(false);
  readonly message = signal<{ type: 'success' | 'danger' | 'info' | 'warning'; text: string } | null>(null);
  readonly presets = signal<Record<string, { api: string; baseUrl: string }>>({});
  readonly allowedHosts = signal<string[]>([]);
  readonly tools = signal<AgentToolView | null>(null);
  readonly sessions = signal<AgentSessionSummary[]>([]);
  readonly proposals = signal<AgentProposalRow[]>([]);
  readonly audit = signal<AgentAuditRow[]>([]);
  readonly usage = signal<AgentUsage | null>(null);
  readonly approving = signal<AgentProposalRow | null>(null);
  readonly newline = String.fromCharCode(10);
  readonly gw = signal<AgentGateways | null>(null);
  readonly skills = signal<AgentSkillsView | null>(null);
  readonly sys = signal<AgentSystemView | null>(null);
  readonly report = signal<AgentSystemReport | null>(null);
  skillState: Record<string, boolean> = {};
  system = { enabled: false, intervalMinutes: 60, model: '' };
  readonly gwDetail = signal<AgentGatewayDetail | null>(null);
  readonly gwLogs = signal<{ pod: string | null; lines: string[]; dropped: number } | null>(null);
  readonly presetNames = computed(() => Object.keys(this.presets()));
  /** Provider/model as persisted in agent_policy (not the unsaved form). */
  readonly savedLlm = computed(() => {
    const llm = this.overview()?.policy?.llm;
    return llm?.provider && llm?.model ? { provider: llm.provider, model: llm.model } : null;
  });
  readonly llmMessage = signal<{ type: 'success' | 'danger'; text: string } | null>(null);
  readonly activeRuntimes = computed(() => (this.overview()?.runtimes || []).filter((r) => r.replicas > 0).length);

  readonly apis = ['openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai'];
  llm = { provider: 'openai', api: 'openai-responses', baseUrl: '', model: '' };
  apiKey = '';
  toolState: Record<string, boolean> = {};
  policy = { enabled: true, defaultRetentionDays: 30, maxRetentionDays: 90, idleMinutes: 30 };
  approveReason = '';

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const [overview, models] = await Promise.all([this.agent.overview(), this.agent.models()]);
      this.overview.set(overview);
      this.presets.set(models.presets);
      this.allowedHosts.set(models.allowedHosts);
      const current = models.current;
      this.llm = {
        provider: current.provider || 'openai',
        api: current.api || models.presets[current.provider || 'openai']?.api || 'openai-responses',
        baseUrl: current.baseUrl || models.presets[current.provider || 'openai']?.baseUrl || '',
        model: current.model || '',
      };
      const p = overview.policy;
      this.policy = { enabled: p.enabled, defaultRetentionDays: p.defaultRetentionDays, maxRetentionDays: p.maxRetentionDays, idleMinutes: p.idleMinutes };
      this.loadError.set('');
    } catch (error) {
      this.loadError.set(this.describe(error));
    }
  }

  select(tab: AgentTab): void {
    this.tab.set(tab);
    const loaders: Partial<Record<AgentTab, () => Promise<void>>> = {
      overview: () => this.load(),
      tools: async () => {
        const view = await this.agent.tools();
        this.tools.set(view);
        this.toolState = Object.fromEntries(view.tools.map((t) => [t.id, t.enabled]));
        const sk = await this.agent.skills();
        this.skills.set(sk);
        this.skillState = Object.fromEntries(sk.skills.map((x) => [x.name, x.enabled]));
      },
      system: async () => {
        const y = await this.agent.system();
        this.sys.set(y);
        this.system = { enabled: y.enabled, intervalMinutes: y.intervalMinutes, model: y.model || '' };
      },
      sessions: async () => this.sessions.set(await this.agent.sessions('all')),
      proposals: async () => this.proposals.set(await this.agent.proposals('all')),
      audit: async () => this.audit.set(await this.agent.audit(200)),
      usage: async () => this.usage.set(await this.agent.usage(30)),
      gateways: async () => {
        this.gw.set(await this.agent.gateways());
        const current = this.gwDetail()?.hash;
        if (current) this.gwDetail.set(await this.agent.gatewayDetail(current));
      },
    };
    void loaders[tab]?.().catch((error) => this.message.set({ type: 'danger', text: this.describe(error) }));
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

  async saveModels(): Promise<void> {
    await this.runLlm('공급자와 모델을 저장했습니다. 이제 2단계에서 API 키를 저장하십시오.', () => this.agent.saveModels({ ...this.llm, model: this.llm.model.trim(), baseUrl: this.llm.baseUrl.trim() }));
  }

  async saveKey(): Promise<void> {
    const key = this.apiKey;
    this.apiKey = '';
    await this.runLlm('API 키를 저장했습니다. 화면에는 지문만 표시됩니다.', () => this.agent.saveKey(key.trim()));
  }

  async deleteKey(): Promise<void> {
    await this.run('API 키를 삭제했습니다. 대화는 "LLM 키 미설정" 상태가 됩니다.', () => this.agent.deleteKey());
  }

  async saveSkills(): Promise<void> {
    const enabled = Object.entries(this.skillState).filter(([, on]) => on).map(([id]) => id);
    await this.run('스킬 허용 목록을 저장했습니다.', async () => this.skills.set(await this.agent.saveSkills(enabled)));
  }

  async saveSystem(): Promise<void> {
    await this.run('시스템 에이전트 설정을 저장했습니다.', async () => this.sys.set(await this.agent.saveSystem({
      enabled: this.system.enabled,
      intervalMinutes: Number(this.system.intervalMinutes),
      model: this.system.model.trim() || null,
    })));
  }

  async runSystemCheck(): Promise<void> {
    await this.run('시스템 점검을 완료했습니다.', async () => {
      const r = await this.agent.runSystemCheck();
      this.report.set(r);
    });
    this.select('system');
  }

  async openReport(id: string): Promise<void> {
    try { this.report.set(await this.agent.systemReport(id)); } catch (error) { this.message.set({ type: 'danger', text: this.describe(error) }); }
  }

  reportLabel(status: string): string {
    return ({ ok: '정상', warn: '경고', critical: '위험', failed: '실패', running: '진행 중' } as Record<string, string>)[status] || status;
  }

  async saveTools(): Promise<void> {
    const enabled = Object.entries(this.toolState).filter(([, on]) => on).map(([id]) => id);
    await this.run('도구 허용 목록을 저장했습니다.', async () => this.tools.set(await this.agent.saveTools(enabled)));
  }

  async saveConfig(): Promise<void> {
    await this.run('정책을 저장했습니다.', () => this.agent.saveConfig({
      enabled: this.policy.enabled,
      defaultRetentionDays: Number(this.policy.defaultRetentionDays),
      maxRetentionDays: Number(this.policy.maxRetentionDays),
      idleMinutes: Number(this.policy.idleMinutes),
    }));
  }

  async purgeNow(): Promise<void> {
    await this.run('만료 대화 정리를 실행했습니다.', async () => {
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
    await this.run('', async () => this.gwLogs.set(await this.agent.gatewayLogs(hash, 200)), false);
  }

  async gatewayAction(hash: string | null, action: 'start' | 'stop' | 'restart'): Promise<void> {
    if (!hash) return;
    const text = action === 'start' ? '게이트웨이를 시작했습니다(1 replica).' : action === 'stop' ? '게이트웨이를 중지했습니다(0 replica).' : '게이트웨이를 재시작했습니다.';
    await this.run(text, () => this.agent.adminRuntime(hash, action));
    this.select('gateways');
  }

  async runtimeAction(hash: string | null, action: 'stop' | 'delete'): Promise<void> {
    if (!hash) return;
    await this.run(action === 'stop' ? '런타임을 0으로 축소했습니다.' : '런타임과 개인 상태를 삭제했습니다.', () => this.agent.adminRuntime(hash, action));
  }

  approve(p: AgentProposalRow): void {
    this.approveReason = '';
    this.approving.set(p);
  }

  async confirmApprove(): Promise<void> {
    const target = this.approving();
    if (!target) return;
    await this.run('승인을 기록했습니다.', async () => {
      await this.agent.approveProposal(target.id, this.approveReason.trim());
      this.approving.set(null);
      this.proposals.set(await this.agent.proposals('all'));
    });
  }

  pullUrl(p: AgentProposalRow): string | null {
    return safePullUrl(p.pull_url);
  }

  stateLabel(state: string): string {
    return state === 'ready' ? '준비됨' : state === 'llm-key-missing' ? 'LLM 키 미설정' : state === 'disabled' ? '비활성' : state;
  }

  fmt(value: string | null | undefined): string {
    return value ? new Date(value).toLocaleString() : '—';
  }

  /** Same as run() but also reports inside the LLM tab, next to the form. */
  private async runLlm(success: string, action: () => Promise<unknown>): Promise<void> {
    this.llmMessage.set(null);
    await this.run(success, action);
    const m = this.message();
    if (m && (m.type === 'success' || m.type === 'danger')) this.llmMessage.set({ type: m.type, text: m.text });
  }

  private async run(success: string, action: () => Promise<unknown>, announce = true): Promise<void> {
    this.busy.set(true);
    try {
      await action();
      if (announce) this.message.set({ type: 'success', text: success });
      await this.load();
    } catch (error) {
      this.message.set({ type: 'danger', text: this.describe(error) });
    } finally {
      this.busy.set(false);
    }
  }

  private describe(error: unknown): string {
    if (error instanceof AgentApiError) {
      if (error.status === 403) return `권한 또는 MFA(AAL2)가 필요합니다: ${error.message}`;
      if (error.status === 409 && /configure the LLM provider/.test(error.message)) return '먼저 1단계에서 공급자와 모델을 저장하십시오. 저장된 공급자가 없어 API 키를 저장할 수 없습니다.';
      if (error.status === 400 && /AGENT_LLM_ALLOWED_HOSTS/.test(error.message)) return `공급자·모델을 저장하지 못했습니다. Base URL 호스트가 허용 목록에 없습니다: ${error.message}`;
      if (error.status === 400) return `입력값을 확인하십시오: ${error.message}`;
      if (error.status === 503) return `AI 에이전트 평면이 이 제어센터에 구성되지 않았습니다: ${error.message}`;
      return `${error.status}: ${error.message}`;
    }
    return (error as Error)?.message || String(error);
  }
}
