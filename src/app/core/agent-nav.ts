import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AgentChatStore } from './agent-chat.store';
import { AgentService } from './agent.service';
import { PerspectiveService } from './perspective.service';

/**
 * 1단 사이드바 'AI 에이전트' = OpenClaw 관리 메뉴(/agent/*).
 * 첫 항목은 네이티브 OpenClaw 콘솔(Control UI, 기본 settings/agents), 이어서 RCC 관리 화면.
 * 대화창은 메뉴가 아니라 헤더 'AI 에이전트' 버튼이 여닫는 오른쪽 패널이다.
 */
export const AGENT_NAV: ReadonlyArray<{ label: string; route: string }> = [
  { label: 'OpenClaw 콘솔', route: '/agent/console' },
  { label: '개요', route: '/agent/overview' },
  { label: 'LLM · API 키', route: '/agent/llm' },
  { label: '게이트웨이(사용자별)', route: '/agent/gateways' },
  { label: '시스템 에이전트', route: '/agent/system' },
  { label: '스킬 · 도구', route: '/agent/skills' },
  { label: '세션 · 사용량 · 감사', route: '/agent/activity' },
  { label: '보존 정책', route: '/agent/retention' },
  { label: '버전 · 상태', route: '/agent/version' },
];

/** RCC 관리 화면 section id (admin-agent.ts data.section) — 경로 끝 조각과 같다. */
export const AGENT_ADMIN_SECTIONS = ['overview', 'llm', 'gateways', 'system', 'skills', 'activity', 'retention', 'version'] as const;

/**
 * /agent/* 진입 조건: 이전 '콘솔 관리 → OpenClaw 관리'와 같다(관리자 화면, 실제 권한 console.agent.admin
 * + AAL2는 백엔드가 요청마다 검사). 에이전트 관리자가 아니면 홈으로 보내고 대화 패널을 연다
 * (예전 /agent 전체 화면 대화 북마크 호환).
 */
export const agentAdminGuard: CanActivateFn = async () => {
  const agent = inject(AgentService);
  const psp = inject(PerspectiveService);
  const chat = inject(AgentChatStore);
  const router = inject(Router);
  const health = await agent.probe().catch(() => null);
  if (health?.permissions?.admin || psp.isAdmin()) return true;
  if (health) chat.panelOpen.set(true);
  return router.parseUrl('/');
};
