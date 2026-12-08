import { NextResponse } from 'next/server';
import { lookupSession } from '@/lib/auth';
import { safeNext, unavailablePath } from '@/lib/safe-next';
import { createClient } from '@/lib/supabase/server';

/**
 * Shared last step of every sign-in, whether it came from the emailed link
 * or the emailed code. Confirms the person is on the roster, records the
 * visit, and sends first-timers to the install walkthrough.
 *
 * A database error is not "not on the roster." The session is left in place
 * so Try again can rerun this check.
 */
export async function finishSignIn(origin: string, next: string) {
  const session = await lookupSession();

  if (session.status === 'error') {
    return redirectTo(origin, unavailablePath(next));
  }

  if (session.status === 'anonymous') {
    return redirectTo(origin, '/sign-in?error=expired');
  }

  if (session.status === 'unrostered') {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error('[auth] sign-out for unrostered user failed', {
        code: error.code,
        status: error.status,
        message: error.message,
      });
    }
    return redirectTo(origin, '/no-access');
  }

  const destination = session.user.last_seen_at ? safeNext(next) : '/welcome';

  const supabase = await createClient();
  await supabase
    .from('users')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', session.user.id);

  return redirectTo(origin, destination);
}

function redirectTo(origin: string, path: string) {
  const target = new URL(path, origin);
  if (target.origin !== new URL(origin).origin) {
    return NextResponse.redirect(new URL('/', origin));
  }
  return NextResponse.redirect(target);
}
