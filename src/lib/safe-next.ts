const BASE = 'https://sign-in.invalid';

/**
 * A same-origin path to use after sign-in.
 *
 * Anything that is not a single-slash relative path is replaced with `/`.
 * Browsers treat `\` as `/`, so a value like `/\evil.com` is protocol-relative
 * and must not be passed to a redirect or to `window.location`.
 */
export function safeNext(next: string | null | undefined): string {
  if (typeof next !== 'string') return '/';
  const candidate = next.trim();
  if (candidate.length === 0 || candidate.length > 2048) return '/';
  if (!candidate.startsWith('/') || candidate.startsWith('//')) return '/';

  let decoded = candidate;
  for (let i = 0; i < 2; i += 1) {
    let nextDecoded: string;
    try {
      nextDecoded = decodeURIComponent(decoded);
    } catch {
      return '/';
    }
    if (nextDecoded === decoded) break;
    decoded = nextDecoded;
  }

  if (!decoded.startsWith('/') || decoded.startsWith('//')) return '/';
  if (decoded.includes('\\') || /[\u0000-\u001f\u007f]/.test(decoded)) return '/';

  let resolved: URL;
  try {
    resolved = new URL(decoded, BASE);
  } catch {
    return '/';
  }
  if (resolved.origin !== BASE) return '/';
  if (!resolved.pathname.startsWith('/') || resolved.pathname.startsWith('//')) {
    return '/';
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

/** Outage page. `next` is where Try again should go, after it is sanitized. */
export function unavailablePath(next?: string | null): string {
  const retry = safeNext(next);
  const params = new URLSearchParams({ reason: 'unavailable' });
  if (retry !== '/') params.set('next', retry);
  return `/no-access?${params.toString()}`;
}
