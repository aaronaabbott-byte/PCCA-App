import { redirect } from 'next/navigation';
import { lookupSession } from '@/lib/auth';
import { safeNext, unavailablePath } from '@/lib/safe-next';
import { SignInForm } from './sign-in-form';

export const dynamic = 'force-dynamic';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Already signed-in visitors skip this page. A session with no roster row
 * is sent through /auth/reject, which signs them out and shows /no-access.
 * Leaving that session in place and bouncing to / would loop.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const nextPath = safeNext(first(params.next));
  const notice = first(params.error) ?? '';
  const session = await lookupSession();

  if (session.status === 'ok') {
    redirect(session.user.last_seen_at ? nextPath : '/welcome');
  }
  if (session.status === 'unrostered') {
    redirect('/auth/reject');
  }
  if (session.status === 'error' && session.signedIn) {
    redirect(unavailablePath(nextPath));
  }

  return (
    <SignInForm
      nextPath={nextPath}
      notice={session.status === 'error' ? 'unavailable' : notice}
    />
  );
}
