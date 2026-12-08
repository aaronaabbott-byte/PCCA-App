'use client';

import { useEffect, useState } from 'react';
import { isEmailOtpType, isServerAuthFailure } from '@/lib/auth-messages';
import { safeNext, unavailablePath } from '@/lib/safe-next';
import { createClient } from '@/lib/supabase/client';
import { Shield } from '@/components/Shield';

/**
 * Finishes a magic link whose tokens arrived in the URL fragment.
 * Server routes cannot see fragments, so /auth/callback hands those here.
 */
export default function AuthSessionPage() {
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function finish() {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const next = safeNext(new URLSearchParams(window.location.search).get('next'));
      const accessToken = hash.get('access_token');
      const refreshToken = hash.get('refresh_token');
      const tokenHash = hash.get('token_hash');
      const type = hash.get('type');
      const hashError = hash.get('error_code') || hash.get('error');

      const fail = (path: string) => {
        if (!cancelled) setProblem('Taking you back to sign in…');
        window.location.replace(path);
      };

      if (hashError) {
        const serverish =
          hashError === 'server_error' ||
          hashError === 'unexpected_failure' ||
          hashError === 'request_timeout';
        fail(serverish ? unavailablePath(next) : '/sign-in?error=expired');
        return;
      }

      try {
        const supabase = createClient();

        if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) {
            fail(
              isServerAuthFailure(error)
                ? unavailablePath(next)
                : '/sign-in?error=expired',
            );
            return;
          }
          window.location.replace(`/auth/complete?next=${encodeURIComponent(next)}`);
          return;
        }

        if (tokenHash && type && isEmailOtpType(type)) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type,
          });
          if (error) {
            fail(
              isServerAuthFailure(error)
                ? unavailablePath(next)
                : '/sign-in?error=expired',
            );
            return;
          }
          window.location.replace(`/auth/complete?next=${encodeURIComponent(next)}`);
          return;
        }
      } catch {
        fail(unavailablePath(next));
        return;
      }

      fail('/sign-in?error=missing_code');
    }

    void finish();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-navy px-6 py-12 text-center">
      <Shield className="h-16 w-auto" />
      <h1 className="mt-6 font-serif text-2xl text-white">Signing you in</h1>
      <p className="mt-3 max-w-sm text-sm text-white/70">
        {problem || 'Finishing the link from your email.'}
      </p>
    </main>
  );
}
