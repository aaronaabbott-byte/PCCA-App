/**
 * Checks that do not need Postgres: which URLs skip the sign-in wall, when
 * the reminder job is allowed to run, and the sign-in helpers that must not
 * blame a family for an outage or send them off-site.
 *
 * The database half of this lives in scripts/rls-test.sql.
 */
import {
  OTP_MAX_LENGTH,
  OTP_MIN_LENGTH,
  describeOtpSendError,
  isAnonymousAuthError,
  isServerAuthFailure,
  verifyCodeFailureMessage,
} from '../src/lib/auth-messages';
import { cronAuthorized } from '../src/lib/cron-auth';
import { inviteSignInUrl } from '../src/lib/invite-link';
import { isAuthPublicPath } from '../src/lib/public-paths';
import { safeNext, unavailablePath } from '../src/lib/safe-next';

let failed = 0;

function check(name: string, ok: boolean) {
  if (ok) {
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}`);
  }
}

const token = '11111111-1111-1111-1111-111111111111';

check('sign-in is public', isAuthPublicPath('/sign-in'));
check('welcome is public', isAuthPublicPath('/welcome'));
check('home is not public', !isAuthPublicPath('/'));
check('calendar reset stays signed-in', !isAuthPublicPath('/api/calendar/reset'));
check('calendar feed is public', isAuthPublicPath(`/api/calendar/${token}`));
check(
  'calendar feed with a trailing slash is public',
  isAuthPublicPath(`/api/calendar/${token}/`),
);
check('a short calendar path is not public', !isAuthPublicPath('/api/calendar/nope'));
check('reminder job is public', isAuthPublicPath('/api/cron/event-reminders'));
check('auth callback is public', isAuthPublicPath('/auth/callback'));
check('auth reject is public', isAuthPublicPath('/auth/reject'));
check('fragment session is public', isAuthPublicPath('/auth/session'));
check('no-access is public', isAuthPublicPath('/no-access'));

const origin = 'https://pcca.app';
function staysHome(path: string) {
  return new URL(path, origin).origin === origin && !path.includes('\\');
}

check('safe next keeps a normal path', safeNext('/calendar?day=1') === '/calendar?day=1');
check('safe next keeps home', safeNext('/') === '/' && safeNext('') === '/');
check('safe next drops a full URL', safeNext('https://evil.com') === '/');
check('safe next drops protocol-relative', safeNext('//evil.com') === '/');
check('safe next drops a backslash host', safeNext('/\\evil.com') === '/');
check('safe next drops a double backslash host', safeNext('/\\\\evil.com') === '/');
check('safe next drops backslash-t host', safeNext('/\\tevil.com') === '/');
check('safe next drops encoded slashes', safeNext('/%2f%2fevil.com') === '/');
check('safe next drops an encoded backslash', safeNext('/%5cevil.com') === '/');
check('safe next trims a same-origin path', safeNext(' /feed') === '/feed');
check('accepted next stays on our origin', staysHome(safeNext('/settings')));
check(
  'rejected next stays on our origin',
  ['//evil.com', '/\\evil.com', 'https://evil.com', '/%2f%2fevil.com'].every(
    (value) => staysHome(safeNext(value)),
  ),
);
check(
  'outage path names the reason and keeps a safe retry',
  unavailablePath('/calendar') === '/no-access?reason=unavailable&next=%2Fcalendar' &&
    unavailablePath('/\\evil.com') === '/no-access?reason=unavailable',
);

check('otp length covers production and the old default', OTP_MIN_LENGTH === 6 && OTP_MAX_LENGTH === 8);

const rateLimited = describeOtpSendError({
  status: 429,
  code: 'over_email_send_rate_limit',
  message: 'For security purposes, you can only request this after 42 seconds.',
});
check('rate limit is not blamed on spelling', rateLimited.kind === 'rate_limit' && rateLimited.retryAfter === 42);
check('rate limit copy does not say spelling', !rateLimited.message.toLowerCase().includes('spelling'));

const notInvited = describeOtpSendError({
  status: 422,
  code: 'otp_disabled',
  message: 'Signups not allowed for otp',
});
check('disabled signup is not on the roster', notInvited.kind === 'not_invited');
check('unknown user is not on the roster', describeOtpSendError({ code: 'user_not_found', status: 400 }).kind === 'not_invited');

const serverSend = describeOtpSendError({
  status: 500,
  code: 'unexpected_failure',
  message: 'Error sending confirmation email',
});
check('send failure is our side', serverSend.kind === 'server');
check(
  'send failure does not blame spelling or the roster',
  !serverSend.message.toLowerCase().includes('spelling') &&
    !serverSend.message.toLowerCase().includes('roster'),
);
check(
  'invalid email still mentions spelling',
  describeOtpSendError({ code: 'email_address_invalid', status: 400 }).kind === 'invalid_email',
);

check(
  'expired code is not an outage',
  verifyCodeFailureMessage({ code: 'otp_expired', status: 403 }).toLowerCase().includes('expired') &&
    !isServerAuthFailure({ code: 'otp_expired', status: 403 }),
);
check(
  'verify outage is our side',
  verifyCodeFailureMessage({ status: 500, code: 'unexpected_failure' }).toLowerCase().includes('our side'),
);
check(
  'missing session is anonymous',
  isAnonymousAuthError({ name: 'AuthSessionMissingError', status: 400, message: 'Auth session missing!' }),
);
check(
  'network failure is a server error',
  isServerAuthFailure({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }),
);

const invite = inviteSignInUrl('https://app.example', {
  hashed_token: 'abc/def',
  verification_type: 'magiclink',
  action_link: 'https://xyz.supabase.co/auth/v1/verify?token=abc',
});
check(
  'invite link uses token_hash on our callback',
  invite === 'https://app.example/auth/callback?token_hash=abc%2Fdef&type=magiclink',
);
check(
  'invite link falls back to the hosted link without a hash',
  inviteSignInUrl('https://app.example', {
    action_link: 'https://xyz.supabase.co/auth/v1/verify?token=abc',
  }) === 'https://xyz.supabase.co/auth/v1/verify?token=abc',
);

check('missing secret is refused', !cronAuthorized(null, undefined));
check('empty secret is refused', !cronAuthorized('Bearer ', ''));
check('wrong secret is refused', !cronAuthorized('Bearer no', 'yes'));
check('secret without the bearer prefix is refused', !cronAuthorized('yes', 'yes'));
check('matching secret is accepted', cronAuthorized('Bearer yes', 'yes'));

if (failed > 0) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}

console.log('\nAll access checks passed.');
