import { NextResponse, type NextRequest } from 'next/server';
import { isEmailOtpType, isServerAuthFailure, type AuthFailure } from '@/lib/auth-messages';
import { finishSignIn } from '@/lib/finish-sign-in';
import { unavailablePath } from '@/lib/safe-next';
import { createClient } from '@/lib/supabase/server';

/**
 * Magic-link landing. Exchanges a PKCE `code`, or a `token_hash` from an
 * invitation, for a session, then hands off to the shared roster check.
 *
 * The link works on a computer and in Safari. It cannot sign in the
 * home-screen app on an iPhone: iOS opens email links in Safari, and Safari
 * and a home-screen app keep separate sign-ins. That is what the code on
 * the sign-in page is for.
 *
 * Some Supabase redirects put the session in the URL fragment. Fragments
 * never reach this server route, so when the query string has neither a
 * code nor a token hash the response is a tiny page that reads the fragment
 * in the browser.
 */
const FRAGMENT_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signing in…</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #032341; color: #fff; font-family: "Open Sans", system-ui, sans-serif; }
  a { color: #fff; }
</style>
</head>
<body>
<p>Finishing sign-in…</p>
<script>
(function () {
  var hash = window.location.hash || '';
  if (hash.length > 1) {
    var next = new URLSearchParams(window.location.search).get('next');
    var target = '/auth/session';
    if (next) target += '?next=' + encodeURIComponent(next);
    window.location.replace(target + hash);
    return;
  }
  window.location.replace('/sign-in?error=missing_code');
})();
</script>
<noscript><p><a href="/sign-in?error=missing_code">Continue to sign in</a></p></noscript>
</body>
</html>`;

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  // Hosted verify redirects sometimes name the hash `token` rather than `token_hash`.
  const tokenHash = searchParams.get('token_hash') ?? searchParams.get('token');
  const type = searchParams.get('type');
  const next = searchParams.get('next') ?? '/';

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return authRedirect(origin, error, 'expired');
    return finishSignIn(origin, next);
  }

  if (tokenHash && type && isEmailOtpType(type)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type,
    });
    if (error) return authRedirect(origin, error, 'expired');
    return finishSignIn(origin, next);
  }

  if (tokenHash || type) {
    return NextResponse.redirect(new URL('/sign-in?error=missing_code', origin));
  }

  return new NextResponse(FRAGMENT_HTML, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function authRedirect(origin: string, error: AuthFailure, fallback: 'expired' | 'missing_code') {
  console.error('[auth] sign-in link failed', {
    code: error.code,
    status: error.status,
    message: error.message,
  });
  const path = isServerAuthFailure(error)
    ? unavailablePath('/')
    : `/sign-in?error=${fallback}`;
  return NextResponse.redirect(new URL(path, origin));
}
