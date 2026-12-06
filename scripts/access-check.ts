/**
 * Checks that do not need Postgres: which URLs skip the sign-in wall, and
 * when the reminder job is allowed to run.
 *
 * The database half of this lives in scripts/rls-test.sql.
 */
import { cronAuthorized } from '../src/lib/cron-auth';
import { isAuthPublicPath } from '../src/lib/public-paths';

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
