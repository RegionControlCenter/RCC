/** Ordering only; tokens must still be validated by the identity server. */
export function sessionIdentity(token: string): { subject: string; issued: number; expires: number; aal: string } | null {
  try {
    const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    if (typeof claims.sub !== 'string' || !claims.sub || !Number.isFinite(claims.iat) || !Number.isFinite(claims.exp)) return null;
    return { subject: claims.sub, issued: claims.iat, expires: claims.exp, aal: claims.aal === 'aal2' ? 'aal2' : 'aal1' };
  } catch { return null; }
}

export function canAdoptSession(current: string, incoming: string, now = Math.floor(Date.now() / 1000)): boolean {
  if (current === incoming) return false;
  const a = sessionIdentity(current), b = sessionIdentity(incoming);
  if (!a || !b || a.subject !== b.subject || b.expires <= now + 5) return false;
  // Never propagate a privilege downgrade from a stale/background tab.
  if (a.aal === 'aal2' && b.aal !== 'aal2') return false;
  return b.issued > a.issued || (b.issued === a.issued && a.aal !== 'aal2' && b.aal === 'aal2');
}
