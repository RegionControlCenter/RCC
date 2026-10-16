// The only DOM/routing adaptation shared by the original Argo components.
// Authentication stays in the RCC host; no bearer or service token enters here.
export const uiBase = '/argocd/original/';
export const apiBase = '/api/platform/argocd/console/';
export const assetBase = '/argocd-assets/v3.5.5/';
export interface RccCallbacks {
  expired: () => void;
  logout: () => void;
  beforeWrite: (
    method: string,
    path: string,
    payload: { body: unknown; snapshot?: { uid: string; generation: number } },
  ) => Promise<{ reason: string; idempotencyKey: string; intent: string }>;
}
let scope: ShadowRoot;
let body: HTMLDivElement;
let callbacks: RccCallbacks;
const snapshots = new Map<string, { uid: string; generation: number }>();
export function configure(root: ShadowRoot, element: HTMLDivElement, host: RccCallbacks) {
  scope = root;
  body = element;
  callbacks = host;
  snapshots.clear();
  (window as any).__RCC_ARGO_STYLE_ROOT__ = root;
}
export const rccDocument: Document = new Proxy(document, {
  set(target, key, value) {
    return Reflect.set(target, key, value, target);
  },
  get(target, key) {
    if (key === 'body' || key === 'documentElement') return body;
    if (key === 'head') return scope;
    if (key === 'activeElement') return scope?.activeElement;
    if (key === 'getElementById') return (id: string) => scope.querySelector('#' + CSS.escape(id));
    if (key === 'querySelector') return scope.querySelector.bind(scope);
    if (key === 'querySelectorAll') return scope.querySelectorAll.bind(scope);
    if (key === 'addEventListener' || key === 'removeEventListener')
      return (type: string, listener: any, options: any) =>
        (scope as any)[key](
          type,
          listener,
          type === 'scroll'
            ? typeof options === 'object'
              ? { ...options, capture: true }
              : true
            : options,
        );
    if (key === 'dispatchEvent') return scope.dispatchEvent.bind(scope);
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
export function rccRect(element: Element) {
  const value = element.getBoundingClientRect(),
    origin = body.getBoundingClientRect();
  return {
    ...value.toJSON(),
    top: value.top - origin.top,
    bottom: value.bottom - origin.top,
    left: value.left - origin.left,
    right: value.right - origin.left,
  };
}
export const rccViewport = {
  get innerWidth() {
    return body.parentElement!.clientWidth;
  },
  get innerHeight() {
    return body.parentElement!.clientHeight;
  },
  get scrollX() {
    return body.scrollLeft;
  },
  get scrollY() {
    return body.scrollTop;
  },
  get pageXOffset() {
    return body.scrollLeft;
  },
  get pageYOffset() {
    return body.scrollTop;
  },
  scrollTo: (...args: any[]) => (body.scrollTo as any)(...args),
  scrollBy: (...args: any[]) => (body.scrollBy as any)(...args),
};
export const reauthenticate = () => callbacks.expired();
export const logout = () => callbacks.logout();
export function observeRead(req: any, path: string) {
  if (/^\/applications\//.test(path))
    req.once('response', (response: any) => {
      const metadata = response.body?.metadata;
      if (metadata?.name && metadata.uid && Number.isSafeInteger(metadata.generation))
        snapshots.set(metadata.name, { uid: metadata.uid, generation: metadata.generation });
    });
  return req;
}
export function protectWrite(req: any, method: string, path: string) {
  const then = req.then.bind(req);
  let result: Promise<unknown> | null = null;
  req.then = (resolve: any, reject: any) => {
    const frozen = structuredClone(req._data || {}),
      name = /^\/applications\/([^/]+)/.exec(path)?.[1];
    result ||= callbacks
      .beforeWrite(method, path, { body: frozen, snapshot: name ? snapshots.get(name) : undefined })
      .then(({ reason, idempotencyKey, intent }) => {
        req._data = structuredClone(frozen);
        req.set('X-RCC-Argo-Reason', encodeURIComponent(reason));
        req.set('X-OS-Idempotency-Key', idempotencyKey);
        req.set('X-RCC-Argo-Intent', intent);
        return new Promise((ok, bad) => then(ok, bad));
      });
    return result.then(resolve, reject);
  };
  return req;
}
