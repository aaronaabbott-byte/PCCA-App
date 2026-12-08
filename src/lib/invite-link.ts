import { isEmailOtpType } from '@/lib/auth-messages';

/**
 * Invitation URL that lands on our callback with `token_hash` and `type`.
 *
 * `generateLink`'s `action_link` goes through Supabase's verify endpoint,
 * which often redirects back with the session in the URL fragment. A server
 * route never sees a fragment, so the person gets "that link was incomplete."
 * `verifyOtp({ token_hash, type })` on our callback does not depend on that.
 */
export function inviteSignInUrl(
  appUrl: string,
  properties:
    | {
        hashed_token?: string | null;
        verification_type?: string | null;
        action_link?: string | null;
      }
    | null
    | undefined,
): string | null {
  if (!properties) return null;

  if (properties.hashed_token) {
    const type =
      properties.verification_type && isEmailOtpType(properties.verification_type)
        ? properties.verification_type
        : 'magiclink';
    try {
      const url = new URL('/auth/callback', appUrl);
      url.searchParams.set('token_hash', properties.hashed_token);
      url.searchParams.set('type', type);
      return url.toString();
    } catch {
      // appUrl was not absolute. Fall through to the hosted link.
    }
  }

  return properties.action_link ?? null;
}
