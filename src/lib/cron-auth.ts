/**
 * The reminder job is public at the sign-in wall, so this check is the
 * lock. A missing secret refuses the call. An empty or wrong secret does too.
 */
export function cronAuthorized(
  authorization: string | null,
  secret: string | undefined = process.env.CRON_SECRET,
): boolean {
  if (!secret) return false;
  return authorization === `Bearer ${secret}`;
}
