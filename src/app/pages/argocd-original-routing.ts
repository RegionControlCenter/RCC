const UI = '/argocd';
const OLD = '/api/platform/argocd/console';
// RCC's own summary is the default. Explicit legacy read-bridge returns still
// resume the reviewed original path through the existing local-only validator.
export function argoEntryDestination(search: string): string {
  return argoLegacyDestination(UI, search) ?? UI + '/summary' + search;
}
// Preserve legacy bookmarks and the original read bridge's expiring-lease return
// without accepting an external redirect or normalizing a traversing pathname.
export function argoLegacyDestination(pathname: string, search: string): string | null {
  if (![UI, UI + '/'].includes(pathname)) return null;
  const params = new URLSearchParams(search);
  if (params.has('app')) return UI + '/summary' + search;
  const value = params.get('nativeReturn');
  if (params.get('auto') !== '1' || !value || value.length > 4000 || !value.startsWith(OLD + '/'))
    return null;
  const raw = value.split('?')[0];
  if (/\\|%5c|(^|\/)\.{1,2}(\/|$)/i.test(raw)) return null;
  try {
    if (
      raw.split('/').some((part) =>
        decodeURIComponent(part)
          .split('/')
          .some((v) => v === '.' || v === '..'),
      )
    )
      return null;
  } catch {
    return null;
  }
  const suffix = value.slice(OLD.length);
  return /^\/(applications|applicationsets|settings|user-info|help)(\/|\?|$)/.test(suffix)
    ? UI + '/original' + suffix
    : null;
}
