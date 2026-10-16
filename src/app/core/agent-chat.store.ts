import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService } from './auth.service';
import { AuthStepUpService } from './auth-step-up.service';
import { AgentVoiceService } from './agent-voice.service';
import { appendDictation } from './agent-voice-controller';
import {
  AgentEvidence,
  AgentProposal,
  AgentService,
  AgentSessionSummary,
  AgentStreamEvent,
  AgentRoutingResult,
  AgentRouteAuthRequest,
} from './agent.service';

export interface ChatTurn {
  messageId?: string;
  role: 'user' | 'assistant';
  text: string;
  status: 'streaming' | 'complete' | 'error';
  evidence: AgentEvidence[];
  proposals: AgentProposal[];
  routing?: AgentRoutingResult[];
}

/** "AI에게 물어보기" 문맥(리소스/알림) — 프롬프트 텍스트만 만든다. 자동 전송하지 않는다. */
export interface AgentAskContext {
  kind?: string;
  namespace?: string;
  name?: string;
  detail?: string;
  question?: string;
}

const ASK_MAX = 1500;

/** 현재 화면 문맥(오른쪽 패널의 문맥 칩). 메타데이터(경로·제목)만 담는다. */
export interface AgentPageContext {
  path: string;
  title: string;
}

export const DOCK_MIN_WIDTH = 340;
export const DOCK_MAX_WIDTH = 920;
export const DOCK_DEFAULT_WIDTH = 400;

/** 화면 경로에 맞는 추천 질문(빈 대화 상태의 칩). */
export function suggestionsFor(path: string): string[] {
  const p = path || '/';
  if (p.startsWith('/agent/overview')) return ['시스템 에이전트의 최근 점검 결과를 요약해줘', 'OpenClaw 게이트웨이 상태에 이상이 있는지 확인해줘', 'rcc-ops MCP 도구로 지금 할 수 있는 일을 알려줘'];
  if (p.startsWith('/manage/change-control')) return ['승인 대기 중인 변경 요청을 요약해줘', '최근 반영된 변경 PR을 정리해줘', '변경 제안은 어떤 절차로 반영되는지 알려줘'];
  if (p.startsWith('/manage/audit') || p.startsWith('/manage/notifications')) return ['최근 경고 알림을 요약해줘', '최근 1시간 Warning 이벤트를 요약해줘', '반복되는 경고가 있는지 찾아줘'];
  if (p.startsWith('/manage')) return ['이 관리 화면에서 확인할 항목을 알려줘', 'RCC 구성요소 상태를 점검해줘', '최근 1시간 Warning 이벤트를 요약해줘'];
  if (p.startsWith('/cc') || p.includes('/namespaces/') || p.includes('kubernetes')) return ['이 화면의 리소스 상태를 점검해줘', '재시작이 잦은 Pod를 찾아줘', '최근 1시간 Warning 이벤트를 요약해줘'];
  if (p.startsWith('/bbss')) return ['BBSS 구성요소(Supabase·Gitea) 상태를 확인해줘', 'polyon-rcc-data 네임스페이스 Pod 상태 알려줘', '최근 1시간 Warning 이벤트를 요약해줘'];
  return ['polyon-rcc 파드 상태 알려줘', '최근 1시간 Warning 이벤트를 요약해줘', '재시작이 잦은 Pod를 찾아줘'];
}

/** 문맥 칩이 붙은 메시지: 백엔드에는 평문 한 줄 접두로만 전달한다. */
export function withPageContext(message: string, ctx: AgentPageContext | null): string {
  if (!ctx) return message;
  const label = `${ctx.title || ctx.path}`.replace(/\s+/g, ' ').slice(0, 120);
  return `[현재 화면] ${label} (${ctx.path.slice(0, 200)})\n${message}`;
}

/** 문맥을 사람이 읽을 수 있는 한 문단 프롬프트로 만든다(비밀값을 넣지 않는다 — 호출자는 메타데이터만 넘긴다). */
export function buildAskPrompt(ctx: AgentAskContext): string {
  const target = [ctx.kind, ctx.namespace ? `${ctx.namespace}/` + (ctx.name ?? '') : ctx.name].filter(Boolean).join(' ');
  const parts = [
    target ? `[대상] ${target}` : '',
    ctx.detail ? `[문맥] ${ctx.detail}` : '',
    ctx.question || (target ? '이 리소스의 현재 상태를 읽기 전용 도구로 확인하고, 문제가 있으면 원인과 조치(필요하면 변경 제안)를 알려줘.' : ''),
  ].filter(Boolean);
  return parts.join('\n').slice(0, ASK_MAX);
}

/**
 * RCC AI 에이전트 대화 상태(루트 단일 인스턴스).
 * 헤더 패널(os-agent-chat)과 전체 화면(/agent)이 같은 대화를 공유한다.
 * 대화 원본은 백엔드가 Supabase에 저장하며, 여기에는 현재 화면 상태만 둔다.
 */
@Injectable({ providedIn: 'root' })
export class AgentChatStore {
  private readonly stepUp = inject(AuthStepUpService);
  readonly routeResuming = signal(false);
  readonly agent = inject(AgentService);
  readonly voice = inject(AgentVoiceService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  readonly busy = signal(false);
  readonly turns = signal<ChatTurn[]>([]);
  readonly sessions = signal<AgentSessionSummary[]>([]);
  readonly sessionId = signal<string | null>(null);
  readonly runtimeState = signal('');
  readonly error = signal('');
  /** 헤더 빠른 대화 패널 열림 상태(어느 화면에서든 "AI에게 물어보기"로 연다). */
  readonly panelOpen = signal(false);
  readonly connectionsOpen = signal(false);
  /** 오른쪽 도킹 패널 폭(px). 사용자별로 localStorage에 저장한다. */
  readonly panelWidth = signal(DOCK_DEFAULT_WIDTH);
  /** 현재 화면 문맥과, 다음 메시지에 첨부할지 여부(문맥 칩). */
  readonly pageContext = signal<AgentPageContext | null>(null);
  readonly attachContext = signal(true);
  readonly suggestions = computed(() => suggestionsFor(this.pageContext()?.path || this.router.url));
  readonly sessionTitle = computed(() => {
    const id = this.sessionId();
    if (!id) return '새 대화';
    return this.sessions().find((s) => s.id === id)?.title || '대화';
  });
  private restoreEpoch = 0;
  private readonly voiceResumeEpoch = signal<number | null>(null);
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private restored = '';
  /** 텍스트 입력(ngModel 바인딩용 일반 필드). */
  draft = '';
  private controller: AbortController | null = null;

  constructor() {
    // 사용자별 패널 상태 복원(로그인 사용자가 바뀌면 그 사용자의 값으로).
    effect(() => {
      const user = this.auth.user();
      if (this.restored === (user || '')) return;
      this.restoreEpoch++;
      this.linkedSession='';
      this.connectionsOpen.set(false);
      this.voice.reset();
      this.stepUp.cancel(this);
      this.controller?.abort();
      this.controller = null;
      if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
      this.busy.set(false); this.turns.set([]); this.sessions.set([]); this.sessionId.set(null); this.error.set('');
      this.restored = user || '';
      if (!user) return;
      try {
        const saved = JSON.parse(localStorage.getItem(this.storageKey(user)) || 'null');
        if (saved && typeof saved === 'object') {
          if (Number.isFinite(saved.width)) this.panelWidth.set(clampWidth(saved.width));
          if (typeof saved.open === 'boolean') this.panelOpen.set(saved.open);
          if (typeof saved.attach === 'boolean') this.attachContext.set(saved.attach);
          if (typeof saved.sessionId === 'string') void this.openSession({ id: saved.sessionId } as AgentSessionSummary);
        }
      } catch { /* ignore malformed state */ }
    });
    effect(() => {
      const user = this.auth.user();
      const state = { open: this.panelOpen(), width: this.panelWidth(), attach: this.attachContext(), sessionId: this.sessionId() };
      if (!user || this.restored !== user) return;
      try { localStorage.setItem(this.storageKey(user), JSON.stringify(state)); } catch { /* storage full/disabled */ }
    });
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {this.capturePageContext();this.openLinkedSession();});
    effect(()=>{if(this.auth.subject())this.openLinkedSession();});
    effect(() => {
      const pending = this.voiceResumeEpoch(), enabled = this.voice.conversation(), ready = this.canChat();
      if (pending === null) return;
      if (!enabled || pending !== this.restoreEpoch) { this.voiceResumeEpoch.set(null); return; }
      if (ready) { this.voiceResumeEpoch.set(null); this.listenForVoiceTurn(); }
    });
  }

  private storageKey(user: string): string {
    return `rcc.agentDock.v1.${user.toLowerCase()}`;
  }
  private linkedSession='';
  private openLinkedSession():void {
    if(!this.auth.subject())return;
    const params=new URLSearchParams(this.router.url.split('?')[1]||'');
    if(params.get('agentConnections')==='1'){this.panelOpen.set(true);this.connectionsOpen.set(true);}
    const id=params.get('agentSession')||'';
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||this.linkedSession===id)return;
    this.linkedSession=id;this.panelOpen.set(true);void this.openSession({id} as AgentSessionSummary);
  }

  setWidth(px: number): void {
    this.panelWidth.set(clampWidth(px));
  }

  /** 현재 화면 제목을 페이지 헤더에서 읽어 문맥 칩으로 쓴다(렌더 후 한 번 더 확인). */
  capturePageContext(): void {
    const read = () => {
      const path = this.router.url.split('#')[0] || '/';
      const el = document.querySelector('#main-content h1.oph-title') || document.querySelector('#main-content h1');
      // os-page-header 제목 뒤의 태그(span.oph-tag)는 빼고 제목 텍스트만 쓴다.
      const own = el ? Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('') : '';
      const title = (own || el?.textContent || document.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      this.pageContext.set({ path: path.split('?')[0], title });
    };
    read();
    setTimeout(read, 400);
  }

  /** 대화창은 헤더 'AI 에이전트' 버튼(Ctrl/⌘+J)이 여닫는 오른쪽 패널뿐이다(전체 화면 대화 페이지 없음). */
  togglePanel(): void {
    if (this.panelOpen()) { this.panelOpen.set(false); return; }
    this.openPanel();
  }

  openPanel(): void {
    this.panelOpen.set(true);
    this.capturePageContext(); void this.agent.probe(); void this.loadSessions();
  }

  /** 패널 넓게 보기(본문 옆 열 유지). 넓으면 기본 폭으로 되돌린다. */
  toggleWide(): void {
    const wide = Math.min(DOCK_MAX_WIDTH, Math.floor((typeof window === 'undefined' ? 1600 : window.innerWidth) * 0.6));
    this.setWidth(this.panelWidth() >= wide - 24 ? DOCK_DEFAULT_WIDTH : wide);
  }

  readonly canChat = computed(() => this.agent.health()?.status === 'ok' && !this.busy());
  readonly runtimeLabel = computed(() => {
    const state = this.runtimeState();
    if (state === 'starting') return '개인 런타임 시작 중';
    if (state === 'ready') return '개인 런타임 준비됨';
    return state;
  });

  /** 문맥 프롬프트로 입력창을 채운다(새 대화로 시작, 전송은 사용자가 한다). */
  prefill(text: string): void {
    const value = String(text || '').slice(0, ASK_MAX);
    if (!value) return;
    if (!this.busy()) this.newChat();
    this.draft = value;
  }

  /**
   * "AI에게 물어보기" — 현재 화면의 문맥으로 입력창을 채우고 헤더 대화 패널을 연다.
   * 페이지를 떠나지 않으며 자동 전송하지 않는다(사용자가 확인 후 보내기).
   */
  ask(text: string): void {
    this.prefill(text);
    this.panelOpen.set(true);
    void this.agent.probe();
  }

  async loadSessions(): Promise<void> {
    try {
      this.sessions.set(await this.agent.sessions());
    } catch (error) {
      this.error.set(`대화 기록을 불러오지 못했습니다: ${(error as Error).message}`);
    }
  }

  newChat(): void {
    if (this.busy()) return;
    this.restoreEpoch++;
    this.voice.stop();
    this.stepUp.cancel(this);
    this.sessionId.set(null);
    this.turns.set([]);
    this.error.set('');
  }

  async openSession(summary: AgentSessionSummary): Promise<void> {
    if (summary.id !== this.sessionId()) {
      this.voice.stop(); this.restoreEpoch++; this.stepUp.cancel(this);
      this.controller?.abort(); this.controller = null;
    }
    const epoch = this.restoreEpoch;
    const user = this.auth.user();
    try {
      const detail = await this.agent.session(summary.id);
      if (epoch !== this.restoreEpoch || user !== this.auth.user()) return;
      this.sessionId.set(summary.id);
      const running = detail.executions?.some((t) => t.status === 'running') || false;
      this.busy.set(running);
      this.turns.set(detail.messages.map((m) => ({
        messageId: m.id,
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.content,
        status: m.status === 'complete' ? 'complete' : m.status === 'pending' ? 'streaming' : 'error',
        evidence: detail.evidence.filter((e) => e.message_id === m.id).map((e) => ({ tool: e.tool, ok: e.ok, summary: e.summary })),
        proposals: detail.proposals.filter((p) => p.message_id === m.id).map((p) => ({
          id: p.id, title: p.title, operation: p.operation, target: `${p.kind}/${p.namespace}/${p.name}`,
          status: p.status, error: p.error || undefined, pullRequest: { number: p.pull_number, url: p.pull_url },
        })),
        routing: detail.routing?.filter(r => r.messageId === m.id) || [],
      })));
      if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
      if (running) this.recoveryTimer = setTimeout(() => { if (epoch === this.restoreEpoch && this.sessionId() === summary.id) void this.openSession(summary); }, 2000);
    } catch (error) {
      if (epoch !== this.restoreEpoch || user !== this.auth.user()) return;
      this.busy.set(false);
      this.error.set(`대화를 열지 못했습니다: ${(error as Error).message}`);
    }
  }

  async deleteCurrent(): Promise<void> {
    const id = this.sessionId();
    if (!id) return;
    try {
      await this.agent.deleteSession(id);
      this.newChat();
      await this.loadSessions();
    } catch (error) {
      this.error.set(`삭제하지 못했습니다: ${(error as Error).message}`);
    }
  }

  stop(): void {
    this.voice.stop();
    this.stepUp.cancel(this);
    const id = this.sessionId();
    if (!id) return;
    void this.agent.stopChat(id).then(() => {
      this.controller?.abort();
      void this.openSession({ id } as AgentSessionSummary);
    }).catch((error) => this.error.set(`중단하지 못했습니다: ${(error as Error).message}`));
  }

  async send(): Promise<void> {
    const epoch = this.restoreEpoch;
    const typed = this.draft.trim();
    if (!typed || !this.canChat()) return;
    // 오른쪽 패널에서 문맥 칩이 켜져 있으면 현재 화면(경로·제목)을 한 줄 접두로 붙인다.
    const ctx = this.panelOpen() && this.attachContext() ? this.pageContext() : null;
    const message = withPageContext(typed, ctx).slice(0, 8000);
    this.voice.pauseIO();
    this.draft = '';
    this.error.set('');
    this.busy.set(true);
    const assistant: ChatTurn = { role: 'assistant', text: '', status: 'streaming', evidence: [], proposals: [] };
    this.turns.update((t) => [...t, { role: 'user', text: message, status: 'complete', evidence: [], proposals: [] }, assistant]);
    this.controller = new AbortController();
    const touch = () => this.turns.update((t) => [...t]);
    const isNew = !this.sessionId();
    try {
      await this.agent.chat(message, this.sessionId(), this.controller.signal, (event: AgentStreamEvent) => {
        if (epoch !== this.restoreEpoch) return;
        switch (event.type) {
          case 'session': this.sessionId.set(event.sessionId); assistant.messageId = event.messageId; break;
          case 'runtime': this.runtimeState.set(event.state); break;
          case 'delta': assistant.text += event.text; touch(); break;
          case 'evidence': assistant.evidence.push(event.evidence); touch(); break;
          case 'proposal': assistant.proposals.push(event.proposal); touch(); break;
          case 'routing': assistant.routing = [...(assistant.routing || []).filter(r => r.runId !== event.routing.runId), event.routing]; touch(); break;
          case 'route-auth-required': void this.resumeRoute(event.request); break;
          case 'error': assistant.status = 'error'; this.error.set(event.error); touch(); break;
          case 'done': if (assistant.status !== 'error') assistant.status = 'complete'; touch(); break;
        }
      });
    } catch (error) {
      if (epoch !== this.restoreEpoch) return;
      assistant.status = 'error';
      if ((error as Error).name !== 'AbortError') this.error.set((error as Error).message);
      touch();
    } finally {
      if (epoch !== this.restoreEpoch) return;
      this.busy.set(false);
      this.controller = null;
      if (isNew) void this.loadSessions();
      const id = this.sessionId();
      if (id) void this.openSession({ id } as AgentSessionSummary);
      if (assistant.status === 'complete' && assistant.text && this.voice.readReplies()) {
        this.voice.speak(assistant.text, () => {
          this.resumeVoiceTurn(epoch);
        });
      } else if (assistant.status === 'complete') this.resumeVoiceTurn(epoch);
      else this.voice.stop();
    }
  }
  startDictation(): void {
    if (this.voice.dictating()) { this.voice.finish(); return; }
    if (!this.canChat()) return;
    this.voice.conversation.set(false);
    const epoch = this.restoreEpoch;
    this.voice.start(text => { if (epoch === this.restoreEpoch) this.draft = appendDictation(this.draft, text); }, { continuous: true });
  }
  toggleVoiceConversation(): void {
    if (this.voice.conversation()) { this.voice.stop(); return; }
    if (!this.canChat()) return;
    this.voice.conversation.set(true); this.voice.readReplies.set(true);
    this.listenForVoiceTurn();
  }
  private resumeVoiceTurn(epoch: number): void {
    if (epoch !== this.restoreEpoch || !this.voice.conversation()) return;
    if (this.canChat()) this.listenForVoiceTurn();
    else if (this.busy()) this.voiceResumeEpoch.set(epoch);
  }
  private listenForVoiceTurn(): void {
    this.voiceResumeEpoch.set(null);
    const epoch = this.restoreEpoch;
    this.voice.start(text => {
      if (epoch !== this.restoreEpoch || !this.voice.conversation() || !this.canChat()) return;
      this.draft = appendDictation(this.draft, text); void this.send();
    });
  }
  toggleReadReplies(): void {
    this.voice.readReplies.update(value => !value);
    if (!this.voice.readReplies() && this.voice.state().phase === 'speaking') {
      this.voice.pauseIO();
      this.resumeVoiceTurn(this.restoreEpoch);
    }
  }
  stopReading(): void {
    this.voice.pauseIO(); this.resumeVoiceTurn(this.restoreEpoch);
  }
  readAloud(text: string): void { this.voice.conversation.set(false); this.voice.speak(text); }
  async resumeRoute(request: AgentRouteAuthRequest): Promise<void> {
    if (this.routeResuming()) return;
    const epoch = this.restoreEpoch, subject = this.auth.subject(); this.routeResuming.set(true);
    try {
      const result = await this.stepUp.withStepUp(() => this.agent.resumeRouting(request), '변경안 준비 이어가기', this, () => epoch === this.restoreEpoch && subject === this.auth.subject());
      if (epoch !== this.restoreEpoch || subject !== this.auth.subject()) return;
      this.turns.update(turns => turns.map(t => t.messageId === result.messageId ? { ...t, routing: [...(t.routing || []).filter(r => r.runId !== result.runId), result] } : t));
      const id = this.sessionId(); if (id && !this.busy()) void this.openSession({ id } as AgentSessionSummary);
    } catch (error) { if (epoch === this.restoreEpoch && subject === this.auth.subject()) this.error.set((error as Error).message); }
    finally { this.routeResuming.set(false); }
  }
}

function clampWidth(px: number): number {
  const max = Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, Math.floor((typeof window === 'undefined' ? 1600 : window.innerWidth) * 0.7)));
  return Math.round(Math.min(max, Math.max(DOCK_MIN_WIDTH, Number(px) || DOCK_DEFAULT_WIDTH)));
}
