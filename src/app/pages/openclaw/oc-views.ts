import { Type } from '@angular/core';
import type { OcView } from './oc-catalog';

/** 화면 종류 → 지연 로딩 컴포넌트(oc-pages-*.ts). app.routes.ts가 OC_SCREENS마다 라우트를 만든다. */
export function loadView(view: OcView): () => Promise<Type<unknown>> {
  switch (view) {
    case 'dashboard': return () => import('./oc-pages-main').then((m) => m.OcDashboardPage);
    case 'agents': return () => import('./oc-pages-main').then((m) => m.OcAgentsPage);
    case 'sessions': return () => import('./oc-pages-main').then((m) => m.OcSessionsPage);
    case 'activity': return () => import('./oc-pages-main').then((m) => m.OcActivityPage);
    case 'automations': return () => import('./oc-pages-main').then((m) => m.OcAutomationsPage);
    case 'usage': return () => import('./oc-pages-main').then((m) => m.OcUsagePage);
    case 'logs': return () => import('./oc-pages-main').then((m) => m.OcLogsPage);
    case 'systems': return () => import('./oc-pages-main').then((m) => m.OcSystemsPage);
    case 'approvals': return () => import('./oc-pages-main').then((m) => m.OcApprovalsPage);
    case 'debug': return () => import('./oc-pages-main').then((m) => m.OcDebugPage);
    case 'plugins': return () => import('./oc-pages-ext').then((m) => m.OcPluginsPage);
    case 'plugin-settings': return () => import('./oc-pages-ext').then((m) => m.OcPluginSettingsPage);
    case 'skills': return () => import('./oc-pages-ext').then((m) => m.OcSkillsPage);
    case 'skill-workshop': return () => import('./oc-pages-ext').then((m) => m.OcSkillWorkshopPage);
    case 'skill-settings': return () => import('./oc-pages-ext').then((m) => m.OcSkillSettingsPage);
    case 'config': return () => import('./oc-pages-settings').then((m) => m.OcConfigPage);
    case 'agent-settings': return () => import('./oc-pages-settings').then((m) => m.OcAgentSettingsPage);
    case 'model-providers': return () => import('./oc-pages-settings').then((m) => m.OcModelProvidersPage);
    case 'channels': return () => import('./oc-pages-settings').then((m) => m.OcChannelsPage);
    case 'secrets': return () => import('./oc-pages-settings').then((m) => m.OcSecretsPage);
    case 'appearance': return () => import('./oc-pages-settings').then((m) => m.OcAppearancePage);
    case 'profile': return () => import('./oc-pages-settings').then((m) => m.OcProfilePage);
    case 'connection': return () => import('./oc-pages-settings').then((m) => m.OcConnectionPage);
    case 'devices': return () => import('./oc-pages-settings').then((m) => m.OcDevicesPage);
    case 'updates': return () => import('./oc-pages-settings').then((m) => m.OcUpdatesPage);
    case 'about': return () => import('./oc-pages-settings').then((m) => m.OcAboutPage);
    case 'settings': return () => import('./oc-pages-settings').then((m) => m.OcSettingsIndexPage);
    case 'screens': return () => import('./oc-pages-settings').then((m) => m.OcScreensPage);
    case 'chat': return () => import('./oc-pages-settings').then((m) => m.OcChatPage);
    case 'notifications': return () => import('./oc-pages-settings').then((m) => m.OcNotificationsPage);
    case 'meetings': return () => import('./oc-pages-settings').then((m) => m.OcMeetingsPage);
    case 'apps': return () => import('./oc-pages-settings').then((m) => m.OcAppsPage);
    case 'approval': return () => import('./oc-pages-settings').then((m) => m.OcApprovalPage);
    case 'question': return () => import('./oc-pages-settings').then((m) => m.OcQuestionPage);
    case 'locked': default: return () => import('./oc-pages-settings').then((m) => m.OcLockedPage);
  }
}
