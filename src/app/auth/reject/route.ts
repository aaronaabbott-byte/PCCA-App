import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { lookupSession } from '@/lib/auth';
import { unavailablePath } from '@/lib/safe-next';

/**
 * Signs out a session that has no roster row, then shows /no-access.
 *
 * requireUser() runs in a Server Component, where the cookie store cannot
 * be cleared. Sending the browser here does the sign-out on the redirect
 * response, so a signed-in unrostered person is not bounced back into the app.
 */
export async function GET(request: NextRequest) {
  const session = await lookupSession();
  const origin = new URL(request.url).origin;

  if (session.status === 'ok') {
    return NextResponse.redirect(new URL('/', origin));
  }
  if (session.status === 'error') {
    return NextResponse.redirect(new URL(unavailablePath('/'), origin));
  }
  if (session.status === 'anonymous') {
    return NextResponse.redirect(new URL('/sign-in', origin));
  }

  const response = NextResponse.redirect(new URL('/no-access', origin));
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options);
          });
        },
      },
    },
  );

  const { error } = await supabase.auth.signOut();
  if (error) {
    console.error('[auth] sign-out before no-access failed', {
      code: error.code,
      status: error.status,
      message: error.message,
    });
  }

  return response;
}
