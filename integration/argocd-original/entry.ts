import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { configure, RccCallbacks, assetBase, uiBase } from './runtime';

// Keep the style target across mounts: webpack evaluates the upstream stylesheet
// modules once. React itself is unmounted on navigation, closing its watches.
let element: HTMLDivElement;
let reactRoot: Root | null = null;
let loading: Promise<any>;
let lease: symbol | null = null;
export async function mount(
  host: HTMLElement,
  callbacks: RccCallbacks,
  signal?: AbortSignal,
): Promise<() => void> {
  if (lease) throw new Error('원본 관리 화면이 이미 연결돼 있습니다.');
  if (signal?.aborted) return () => {};
  const owner = Symbol();
  lease = owner;
  const originalTitle = document.title;
  const resize = new ResizeObserver(() => window.dispatchEvent(new Event('resize')));
  const cleanup = () => {
    if (lease !== owner) return;
    lease = null;
    resize.disconnect();
    reactRoot?.unmount();
    reactRoot = null;
    element?.remove();
    document.title = originalTitle;
  };
  signal?.addEventListener('abort', cleanup, { once: true });
  if (!element) {
    element = document.createElement('div');
    element.style.cssText = 'height:100%;width:100%;min-height:0;min-width:0;';
    const shadow = element.attachShadow({ mode: 'open' });
    const reset = document.createElement('style');
    reset.textContent =
      ':host{all:initial;display:block;height:100%;font:16px Heebo,sans-serif;color:#363c4a;line-height:1.5}.rcc-argo-document{position:relative;contain:layout paint style;container:rcc-argo-viewport / size;height:100%;width:100%;overflow:hidden}.rcc-argo-body{height:100%;width:100%;margin:0;overflow:auto;overscroll-behavior:contain;font:16px Heebo,sans-serif;}#app{width:100%;margin:0}';
    shadow.appendChild(reset);
    const frame = document.createElement('div');
    frame.className = 'rcc-argo-document';
    const body = document.createElement('div');
    body.className = 'rcc-argo-body';
    const target = document.createElement('div');
    target.id = 'app';
    body.appendChild(target);
    frame.appendChild(body);
    shadow.appendChild(frame);
    configure(shadow, body, callbacks);
    for (const href of [assetBase + 'assets/fonts.css', assetBase + 'rcc-fonts.css']) {
      if (document.head.querySelector(`link[data-rcc-argo-fonts="${href}"]`)) continue;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.dataset.rccArgoFonts = href;
      document.head.appendChild(link);
    }
  } else
    configure(element.shadowRoot!, element.shadowRoot!.querySelector('.rcc-argo-body')!, callbacks);
  host.appendChild(element);
  resize.observe(host);
  loading ||= import('__ARGO_APP__');
  const { App, history } = await loading;
  if (lease !== owner || !element.isConnected) {
    cleanup();
    return () => {};
  }
  // The original history singleton survives lazy-module reuse. Reconcile it
  // with the RCC navigation before remounting, not with a stale open dialog.
  const pathname = window.location.pathname;
  const relative = pathname.startsWith(uiBase) ? '/' + pathname.slice(uiBase.length) : '/';
  const current = relative + window.location.search + window.location.hash;
  if (history.location.pathname + history.location.search + history.location.hash !== current)
    history.replace(current);
  reactRoot = createRoot(element.shadowRoot!.querySelector('#app')!);
  reactRoot.render(React.createElement(App));
  return cleanup;
}
