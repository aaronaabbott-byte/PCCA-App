const PUBLIC_PREFIXES = [
  '/sign-in',
  '/auth/callback',
  '/auth/complete',
  '/auth/reject',
  '/auth/session',
  '/welcome',
  '/no-access',
];

/**
 * Paths that must answer without a session cookie.
 *
 * The calendar feed is fetched by the phone's calendar app, which never
 * signs in. The link itself is the secret. The reminder job is called by
 * the host's scheduler, which sends CRON_SECRET instead of a session.
 * Resetting a calendar link stays behind sign-in.
 */
export function isAuthPublicPath(pathname: string): boolean {
  const path =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname;

  if (PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (path === '/api/cron/event-reminders') return true;
  return /^\/api\/calendar\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    path,
  );
}
