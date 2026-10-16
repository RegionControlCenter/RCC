/** Non-sensitive preferences, scoped to the authenticated subject and this browser. */
export function argoFavoritesKey(subject: string): string {
  return 'polyon.rcc.argocd.favorites.v1:' + encodeURIComponent(subject);
}
function normalize(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(v)))].slice(0, 1000) : [];
}
export function readArgoFavorites(storage: Pick<Storage, 'getItem'>, subject: string): string[] {
  if (!subject) return [];
  const raw = storage.getItem(argoFavoritesKey(subject));
  if (!raw) return [];
  if (raw.length > 270000) throw new Error('Invalid favorites preference');
  try { return normalize(JSON.parse(raw)); } catch { return []; }
}
export function writeArgoFavorites(storage: Pick<Storage, 'setItem'>, subject: string, favorites: readonly string[]): void {
  if (subject) storage.setItem(argoFavoritesKey(subject), JSON.stringify(normalize(favorites)));
}
