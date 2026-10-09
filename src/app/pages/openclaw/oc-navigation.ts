import { ocUrl, screenById } from './oc-catalog';
import type { OcMenuIcon } from './oc-menu-icons';

export interface OcNavigationItem { label: string; route: string; icon: OcMenuIcon }
export interface OcNavigationGroup { label: string; items: readonly OcNavigationItem[] }
function item(id: string, label: string, icon: OcMenuIcon): OcNavigationItem {
  const screen = screenById(id);
  if (!screen) throw new Error(`Missing native OpenClaw screen: ${id}`);
  return { label, route: ocUrl(screen), icon };
}

/** Original OpenClaw settings groups/order, mapped to existing RCC native routes. */
export const OC_NAVIGATION: readonly OcNavigationGroup[] = [
  { label: '', items: [item('profile', '프로필', 'circleUser'), item('appearance', '화면 설정', 'palette'), item('notifications', '알림', 'bell')] },
  { label: '연결', items: [
    item('connection', 'Gateway', 'radio'), item('channels', '채널', 'link'), item('communications', '커뮤니케이션', 'send'),
    item('talk', '음성 대화', 'mic'), item('devices', '기기', 'monitorSmartphone'), item('cloud-workers', '클라우드 워커', 'server'),
  ] },
  { label: '에이전트 & 도구', items: [
    item('agents', '에이전트', 'bot'), item('model-providers', '모델', 'box'), item('search', '검색', 'search'),
    item('plugin-settings', '플러그인', 'plug'), item('skill-settings', 'Skills', 'bookOpenText'), item('mcp', 'MCP', 'wrench'),
    item('memory', '메모리', 'book'), item('automation', '자동화', 'terminal'),
  ] },
  { label: '개인정보 보호 & 보안', items: [
    item('security', '개인정보 보호 및 보안', 'shieldCheck'), item('secrets', '비밀 정보', 'key'), item('approvals', '승인', 'badgeCheck'),
  ] },
  { label: '시스템', items: [
    item('infrastructure', '인프라', 'globe'), item('labs', '실험실', 'flaskConical'), item('advanced', '고급', 'fileCode'),
    item('debug', '디버그', 'bug'), item('logs', '로그', 'scrollText'), item('updates', '업데이트', 'download'), item('about', '정보', 'fileText'),
  ] },
  // Retain the existing RCC native operational views without mixing them into the original settings groups.
  { label: '운영', items: [
    item('dashboard', '대시보드', 'layoutDashboard'), item('agents-home', '에이전트 목록', 'bot'), item('sessions', '세션', 'fileText'),
    item('activity', '활동', 'activity'), item('cron', '자동화 작업', 'calendarClock'), item('plugins', '마켓플레이스', 'plug'),
    item('skills', '스킬 라이브러리', 'bookOpenText'), item('skill-workshop', '스킬 워크숍', 'wrench'), item('usage', '사용량', 'coins'),
    item('systems', '시스템 · 환경', 'monitor'), item('settings', '설정 개요', 'settings'), item('config', '전체 설정', 'settings'),
    item('screens', '전체 화면 목록', 'layoutDashboard'),
  ] },
];
