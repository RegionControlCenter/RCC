/* SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 * PolyON integration: authenticate with the real RCC identity, never a baked-in
 * Stalwart access token. All privileged upstream credentials remain server-side.
 */
import { useAuthStore } from '@/stores/authStore';
import { useCacheStore } from '@/stores/cacheStore';

export const RCC_EMBED = import.meta.env.VITE_RCC_EMBED === 'true';
const origin = window.location.origin;
const challenge = crypto.randomUUID();
let subject: string | null = null;
let navigate: ((path: string) => void) | null = null;
let resolveReady: (() => void) | undefined;
const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
function post(value: Record<string, unknown>) {
  if (window.parent !== window) window.parent.postMessage({ ...value, challenge }, origin);
}
function relativePath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192 || !value.startsWith('/') || value.startsWith('//') || /[\x00-\x20\\]/.test(value)) return null;
  const url = new URL('/stalwart-console' + value, origin);
  if (!url.pathname.startsWith('/stalwart-console/')) return null;
  for (const key of url.searchParams.keys()) if (/^(token|password|secret|code)$/i.test(key)) return null;
  return url.pathname.slice('/stalwart-console'.length) + url.search + url.hash;
}
if (RCC_EMBED) {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== window.parent || event.data?.challenge !== challenge) return;
    const data = event.data;
    if (data.type === 'polyon.stalwart.navigate') {
      const path = relativePath(data.path); if (path) navigate?.(path);
      return;
    }
    if (data.type === 'polyon.stalwart.clear') {
      useAuthStore.getState().logout(); useCacheStore.getState().clearAll();
      window.location.replace('/stalwart-console/login'); return;
    }
    if (data.type !== 'polyon.stalwart.auth' || typeof data.token !== 'string' || data.token.length > 16384 || typeof data.subject !== 'string' || !Number.isFinite(data.expiresAt) || data.expiresAt * 1000 <= Date.now()) return;
    if (subject && subject !== data.subject) { useAuthStore.getState().logout(); useCacheStore.getState().clearAll(); window.location.reload(); return; }
    subject = data.subject;
    useAuthStore.getState().setTokens(data.token, '', Math.max(1, data.expiresAt - Date.now() / 1000), '');
    resolveReady?.(); resolveReady = undefined;
  });
}
export async function initializeRccBridge(): Promise<boolean> {
  if (!RCC_EMBED) return true;
  if (window.parent === window) return false;
  post({ type: 'polyon.stalwart.ready' });
  const timer = window.setInterval(() => post({ type: 'polyon.stalwart.ready' }), 1000);
  try { await ready; return true; } finally { window.clearInterval(timer); }
}
export function connectRccNavigation(callback: (path: string) => void) { navigate = callback; }
export function publishRccLocation(path: string) {
  const value = relativePath(path); if (value) post({ type: 'polyon.stalwart.location', path: value });
}
export function rccMfaRequired(){post({type:'polyon.stalwart.mfa-required'});}
export function rccConnectionLost() { post({ type: 'polyon.stalwart.disconnected' }); }
export function RccDisconnected() {
  return <main style={{ padding: '40px', fontFamily: 'sans-serif' }}>
    <h1>RCC 메일 관리 연결</h1><p>RCC 관리자 로그인을 확인한 뒤 다시 연결하십시오.</p>
    <p>Stalwart 관리자 비밀번호를 이 화면에 입력할 필요가 없습니다.</p>
    <button onClick={() => post({ type: 'polyon.stalwart.reconnect' })}>RCC에서 다시 연결</button>
    <p><a href="/mail" target="_top">RCC 메일 관리로 이동</a></p>
  </main>;
}

export function openRccExtension(feature:string,q?:string){if(RCC_EMBED)post({type:"polyon.stalwart.extension",feature,...(typeof q==="string"?{q:q.slice(0,200)}:{})});}
