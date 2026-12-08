import { redirect, unstable_rethrow } from 'next/navigation';
import { isAnonymousAuthError, type AuthFailure } from '@/lib/auth-messages';
import { unavailablePath } from '@/lib/safe-next';
import { createClient } from '@/lib/supabase/server';
import type { AppUser } from '@/lib/types';

/**
 * Invite-only enforcement lives in the database. A person can hold a valid
 * Supabase session and still have no `users` row, which means an admin never
 * added them. A failed lookup is not the same thing: that is an outage, and
 * it must not be reported as "not on the roster."
 */
export type SessionLookup =
  | { status: 'anonymous' }
  | { status: 'unrostered' }
  | { status: 'error'; signedIn: boolean }
  | { status: 'ok'; user: AppUser };

function logAuthFailure(context: string, error: AuthFailure, authUserId?: string) {
  console.error(`[auth] ${context}`, {
    authUserId,
    code: error.code,
    status: error.status,
    message: error.message,
  });
}

function rowFromRpc(data: unknown): AppUser | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const id = (row as { id?: unknown }).id;
  if (typeof id !== 'string' || id.length === 0) return null;
  return row as AppUser;
}

export async function lookupSession(): Promise<SessionLookup> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();

    if (error) {
      if (isAnonymousAuthError(error)) return { status: 'anonymous' };
      logAuthFailure('session lookup failed', error);
      return { status: 'error', signedIn: false };
    }
    if (!data.user) return { status: 'anonymous' };

    // The database attaches this login to the roster row. It matches the
    // confirmed email on the session, and it will not overwrite a row that
    // already has a login. A direct update from the client cannot do this:
    // families are not allowed to write auth_user_id.
    const { data: row, error: rpcError } = await supabase.rpc('link_my_account');
    if (rpcError) {
      logAuthFailure('link_my_account failed', rpcError, data.user.id);
      return { status: 'error', signedIn: true };
    }

    const appUser = rowFromRpc(row);
    if (!appUser) return { status: 'unrostered' };
    return { status: 'ok', user: appUser };
  } catch (err) {
    // cookies() during static rendering throws a control-flow error. It is
    // not an auth failure, and swallowing it would pin a page as static.
    unstable_rethrow(err);
    const message = err instanceof Error ? err.message : 'session lookup threw';
    logAuthFailure('session lookup threw', { message, name: err instanceof Error ? err.name : undefined });
    return { status: 'error', signedIn: false };
  }
}

/**
 * The app user row for the current session, or null when there is nothing
 * to show. Database errors are logged inside lookupSession and also come
 * back as null so API routes fail closed.
 */
export async function getCurrentUser(): Promise<AppUser | null> {
  const session = await lookupSession();
  return session.status === 'ok' ? session.user : null;
}

/**
 * Use in any page that requires a signed-in, rostered user.
 *
 * Signed-out visitors go to /sign-in. A real session with no roster row is
 * signed out and sent to /no-access (via /auth/reject, which can clear the
 * cookie). A database or RPC failure stays signed in and shows an outage
 * page, so a missing function is not reported as "not on the roster" and
 * does not bounce forever between / and /sign-in.
 */
export async function requireUser(): Promise<AppUser> {
  const session = await lookupSession();
  if (session.status === 'ok') return session.user;
  if (session.status === 'unrostered') redirect('/auth/reject');
  if (session.status === 'error' && session.signedIn) redirect(unavailablePath('/'));
  redirect('/sign-in');
}

/** Use in admin pages and admin route handlers. */
export async function requireAdmin(): Promise<AppUser> {
  const user = await requireUser();
  if (user.role !== 'admin') redirect('/');
  return user;
}

export function displayName(user: {
  first_name: string;
  last_name: string;
  email: string;
}): string {
  const name = `${user.first_name} ${user.last_name}`.trim();
  return name.length > 0 ? name : user.email;
}
