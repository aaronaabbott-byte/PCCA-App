import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import type { AppUser } from '@/lib/types';

/**
 * The app user row for the current session, or null when signed out.
 *
 * Invite-only enforcement lives here: a person can hold a valid Supabase
 * auth session and still have no `users` row, which means an admin never
 * added them. They get no access.
 */
export async function getCurrentUser(): Promise<AppUser | null> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // The database attaches this login to the roster row. It matches the
  // confirmed email on the session, and it will not overwrite a row that
  // already has a login. A direct update from the client cannot do this:
  // families are not allowed to write auth_user_id.
  const { data, error } = await supabase.rpc('link_my_account');
  if (error || !data) return null;
  return data as AppUser;
}

/** Use in any page that requires a signed-in, rostered user. */
export async function requireUser(): Promise<AppUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/sign-in');
  return user;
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
