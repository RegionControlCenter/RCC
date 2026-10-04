import { computed, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  AgentEvidence,
  AgentProposal,
  AgentService,
  AgentSessionSummary,
  AgentStreamEvent,
} from './agent.service';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  status: 'streaming' | 'complete' | 'error';
  evidence: AgentEvidence[];
  proposals: AgentProposal[];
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
  readonly agent = inject(AgentService);
  private readonly router = inject(Router);

  readonly busy = signal(false);
  readonly turns = signal<ChatTurn[]>([]);
  readonly sessions = signal<AgentSessionSummary[]>([]);
  readonly sessionId = signal<string | null>(null);
  readonly runtimeState = signal('');
  readonly error = signal('');
  /** 헤더 빠른 대화 패널 열림 상태(어느 화면에서든 "AI에게 물어보기"로 연다). */
  readonly panelOpen = signal(false);
  /** 텍스트 입력(ngModel 바인딩용 일반 필드). */
  draft = '';
  private controller: AbortController | null = null;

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
    // 전체 화면 대화(/agent)에서는 같은 입력창이 이미 보이므로 패널을 겹쳐 열지 않는다.
    if (!this.onAgentPage()) this.panelOpen.set(true);
    void this.agent.probe();
  }

  onAgentPage(): boolean {
    return this.router.url === '/agent' || this.router.url.startsWith('/agent?');
  }

  async loadSessions(): Promise<void> {
    try {
      this.sessions.set(await this.agent.sessions());
    } catch (error) {
      this.error.set(`대화 기록을 불러오지 못했습니다: ${(error as Error).message}`);
    }
  }

  newChat(): void {
    this.sessionId.set(null);
    this.turns.set([]);
    this.error.set('');
  }

  async openSession(summary: AgentSessionSummary): Promise<void> {
    try {
      const detail = await this.agent.session(summary.id);
      this.sessionId.set(summary.id);
      this.turns.set(detail.messages.map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.content,
        status: m.status === 'complete' ? 'complete' : 'error',
        evidence: detail.evidence.filter((e) => e.message_id === m.id).map((e) => ({ tool: e.tool, ok: e.ok, summary: e.summary })),
        proposals: detail.proposals.filter((p) => p.message_id === m.id).map((p) => ({
          id: p.id, title: p.title, operation: p.operation, target: `${p.kind}/${p.namespace}/${p.name}`,
          status: p.status, error: p.error || undefined, pullRequest: { number: p.pull_number, url: p.pull_url },
        })),
      })));
    } catch (error) {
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
    this.controller?.abort();
  }

  async send(): Promise<void> {
    const message = this.draft.trim();
    if (!message || !this.canChat()) return;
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
        switch (event.type) {
          case 'session': this.sessionId.set(event.sessionId); break;
          case 'runtime': this.runtimeState.set(event.state); break;
          case 'delta': assistant.text += event.text; touch(); break;
          case 'evidence': assistant.evidence.push(event.evidence); touch(); break;
          case 'proposal': assistant.proposals.push(event.proposal); touch(); break;
          case 'error': assistant.status = 'error'; this.error.set(event.error); touch(); break;
          case 'done': if (assistant.status !== 'error') assistant.status = 'complete'; touch(); break;
        }
      });
    } catch (error) {
      assistant.status = 'error';
      if ((error as Error).name !== 'AbortError') this.error.set((error as Error).message);
      touch();
    } finally {
      this.busy.set(false);
      this.controller = null;
      if (isNew) void this.loadSessions();
    }
  }
}
