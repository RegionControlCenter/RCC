import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AgentChatStore } from './agent-chat.store';
import { AgentService } from './agent.service';
import { PerspectiveService } from './perspective.service';
import { OC_SCREENS, ocUrl } from '../pages/openclaw/oc-catalog';

/**
 * 1단 사이드바 'AI 에이전트' = OpenClaw 관리 메뉴(/agent/*).
 * - 'OpenClaw' 묶음: OpenClaw Control UI 화면을 RCC 디자인으로 다시 만든 네이티브 화면(/agent/oc/*).
 *   1단은 진입 링크만 두고, 주 메뉴와 설정 섹션은 AgentLayout의 2단 메뉴에서 표시한다.
 * - 'RCC 관리' 묶음: RCC 자체 관리 화면.
 * 예전 iframe 콘솔(/agent/console)은 메뉴에 없다(관리자용 숨은 비상 경로로만 남음).
 * 대화창은 메뉴가 아니라 헤더 'AI 에이전트' 버튼이 여닫는 오른쪽 패널이다.
 */
export interface AgentNavItem { label: string; route: string; section: 'OpenClaw' | 'RCC 관리'; sectionStart?: boolean }
const RCC_ITEMS: ReadonlyArray<{ label: string; route: string }> = [
  { label: '개요', route: '/agent/overview' },
  { label: 'LLM · API 키', route: '/agent/llm' },
  { label: '판단 · 업무 경로', route: '/agent/routing' },
  { label: '게이트웨이(사용자별)', route: '/agent/gateways' },
  { label: '시스템 에이전트', route: '/agent/system' },
  { label: '스킬 · 도구', route: '/agent/skills' },
  { label: '세션 · 사용량 · 감사', route: '/agent/activity' },
  { label: '보존 정책', route: '/agent/retention' },
  { label: '버전 · 상태', route: '/agent/version' },
];
export const AGENT_NAV: ReadonlyArray<AgentNavItem> = [
  ...OC_SCREENS.filter((s) => s.group === 'main').map((s, i) => ({ label: s.label, route: ocUrl(s), section: 'OpenClaw' as const, sectionStart: i === 0 })),
  ...RCC_ITEMS.map((r, i) => ({ ...r, section: 'RCC 관리' as const, sectionStart: i === 0 })),
];
/** 'AI 에이전트' 첫 화면 */
export const AGENT_HOME = '/agent/oc/dashboard';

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
