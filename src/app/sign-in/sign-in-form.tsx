'use client';

import { useEffect, useRef, useState } from 'react';
import {
  OTP_MAX_LENGTH,
  OTP_MIN_LENGTH,
  OTP_RESEND_COOLDOWN_SECONDS,
  SIGN_IN_NOTICES,
  describeOtpSendError,
  verifyCodeFailureMessage,
} from '@/lib/auth-messages';
import { safeNext } from '@/lib/safe-next';
import { createClient } from '@/lib/supabase/client';
import { Shield } from '@/components/Shield';

/*
 * Two ways in, from one email:
 *
 *   The code. Works everywhere, and is the only thing that works in the
 *   home-screen app on an iPhone. iOS opens email links in Safari, and
 *   Safari and a home-screen app keep separate sign-ins, so a tapped link
 *   signs in Safari and leaves the app at this screen.
 *
 *   The link. Still fine on a computer or in a browser tab.
 *
 * Once in, the session refreshes itself on every visit and the cookie lasts
 * 400 days from the last one, so nobody is signed out unless they choose
 * Sign out.
 */

type Step = 'email' | 'code';

interface SignInFormProps {
  nextPath: string;
  notice: string;
}

export function SignInForm({ nextPath, notice }: SignInFormProps) {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const codeInput = useRef<HTMLInputElement>(null);
  const verifyLock = useRef(false);

  const [linkError, setLinkError] = useState(SIGN_IN_NOTICES[notice] ?? '');
  const shown = message || linkError;
  const cooldownActive = cooldown > 0;

  useEffect(() => {
    if (step === 'code') codeInput.current?.focus();
  }, [step]);

  useEffect(() => {
    if (!cooldownActive) return;
    const id = setInterval(() => {
      setCooldown((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldownActive]);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    if (busy || cooldown > 0) return;
    setBusy(true);
    setMessage('');
    setLinkError('');

    try {
      const { error } = await createClient().auth.signInWithOtp({
        email: email.trim().toLowerCase(),
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback`,
          // Invite-only: never create an auth user for an address the school
          // has not rostered.
          shouldCreateUser: false,
        },
      });

      if (error) {
        const failure = describeOtpSendError(error);
        setMessage(failure.message);
        if (failure.kind === 'rate_limit') {
          setCooldown(failure.retryAfter ?? OTP_RESEND_COOLDOWN_SECONDS);
        }
        return;
      }

      setCode('');
      setStep('code');
      setCooldown(OTP_RESEND_COOLDOWN_SECONDS);
    } catch {
      setMessage(
        describeOtpSendError({ name: 'AuthRetryableFetchError', status: 0 }).message,
      );
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(token: string) {
    if (verifyLock.current) return;
    if (token.length < OTP_MIN_LENGTH || token.length > OTP_MAX_LENGTH) return;
    verifyLock.current = true;
    setBusy(true);
    setMessage('');
    setLinkError('');

    try {
      const { error } = await createClient().auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token,
        type: 'email',
      });

      if (error) {
        setMessage(verifyCodeFailureMessage(error));
        verifyLock.current = false;
        setBusy(false);
        return;
      }

      const next = safeNext(nextPath);
      // Full navigation into the route handler, and drop the code form from
      // history. A client-side router push does not deliver the new session
      // cookie to /auth/complete.
      window.location.replace(`/auth/complete?next=${encodeURIComponent(next)}`);
    } catch {
      setMessage(
        verifyCodeFailureMessage({ name: 'AuthRetryableFetchError', status: 0 }),
      );
      verifyLock.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-navy px-6 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Shield className="h-16 w-auto" />
          <h1 className="mt-5 font-serif text-2xl text-white">
            Providence Academy
          </h1>
          <p className="mt-1 text-sm text-white/70">Community App</p>
        </div>

        {step === 'email' ? (
          <form onSubmit={sendCode} className="rounded-lg bg-white p-6">
            <label htmlFor="email" className="block text-sm font-semibold text-navy">
              Email address
            </label>
            <p className="mt-1 text-xs text-gray-500">
              Use the address the school has on file. We will email you a
              sign-in code. No password needed.
            </p>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-3 w-full rounded border border-gray-300 bg-white px-3 py-2 text-base text-gray-900 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
              placeholder="you@example.com"
            />

            {shown && (
              <p role="alert" className="mt-3 rounded bg-red/5 p-3 text-sm text-red">
                {shown}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || cooldown > 0}
              className="mt-4 w-full rounded bg-navy px-4 py-2.5 font-semibold text-white transition hover:bg-navy/90 disabled:opacity-60"
            >
              {busy ? 'Sending…' : cooldown > 0 ? `Wait ${cooldown}s` : 'Email me a code'}
            </button>
          </form>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void verifyCode(code);
            }}
            className="rounded-lg bg-white p-6"
          >
            <h2 className="font-serif text-xl text-navy">Check your email</h2>
            <p className="mt-1 text-sm text-gray-600">
              We sent a code to <strong className="break-all">{email}</strong>.
              Enter it here. Codes are {OTP_MIN_LENGTH} to {OTP_MAX_LENGTH} digits.
            </p>

            <label htmlFor="code" className="sr-only">
              Sign-in code
            </label>
            <input
              id="code"
              ref={codeInput}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern={`[0-9]{${OTP_MIN_LENGTH},${OTP_MAX_LENGTH}}`}
              maxLength={OTP_MAX_LENGTH}
              required
              aria-describedby="code-hint"
              value={code}
              onChange={(event) => {
                const digits = event.target.value
                  .replace(/\D/g, '')
                  .slice(0, OTP_MAX_LENGTH);
                setCode(digits);
                if (digits.length === OTP_MAX_LENGTH) void verifyCode(digits);
              }}
              className="mt-4 w-full rounded border border-gray-300 bg-white px-3 py-3 text-center font-mono text-2xl tracking-[0.3em] text-gray-900 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
              placeholder={'•'.repeat(OTP_MAX_LENGTH)}
            />
            <p id="code-hint" className="mt-2 text-center text-xs text-gray-500">
              {OTP_MIN_LENGTH} to {OTP_MAX_LENGTH} digits. An {OTP_MAX_LENGTH}-digit
              code is submitted when the last digit is entered.
            </p>

            {shown && (
              <p role="alert" className="mt-3 rounded bg-red/5 p-3 text-sm text-red">
                {shown}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || code.length < OTP_MIN_LENGTH}
              className="mt-4 w-full rounded bg-navy px-4 py-2.5 font-semibold text-white transition hover:bg-navy/90 disabled:opacity-60"
            >
              {busy ? 'Signing in…' : 'Sign in'}
            </button>

            <div className="mt-4 flex justify-between gap-3 text-sm">
              <button
                type="button"
                onClick={() => {
                  setStep('email');
                  setMessage('');
                  setCode('');
                  setCooldown(0);
                }}
                className="text-gray-500 underline underline-offset-2"
              >
                Different email
              </button>
              <button
                type="button"
                onClick={() => void sendCode()}
                disabled={busy || cooldown > 0}
                className="text-right text-red underline underline-offset-2 disabled:no-underline disabled:opacity-60"
              >
                {cooldown > 0 ? `Send a new code (${cooldown}s)` : 'Send a new code'}
              </button>
            </div>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-white/60">
          Accounts are created by the school. If you do not have access, contact
          the front office.
        </p>
      </div>
    </main>
  );
}
