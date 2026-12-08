/**
 * Supabase OTP length is configured per project (6–10). Production sends 8.
 * The form accepts 6 through 8 so a project still on the default of 6 works,
 * and so the field is not stuck on a 6-dot hint.
 */
export const OTP_MIN_LENGTH = 6;
export const OTP_MAX_LENGTH = 8;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

const EMAIL_OTP_TYPES = [
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
] as const;

export type SupportedEmailOtpType = (typeof EMAIL_OTP_TYPES)[number];

export function isEmailOtpType(value: string): value is SupportedEmailOtpType {
  return (EMAIL_OTP_TYPES as readonly string[]).includes(value);
}

/** Notices carried on `/sign-in?error=`. Unknown values are ignored. */
export const SIGN_IN_NOTICES: Record<string, string> = {
  expired: 'That link has expired or was already used. Request a new code below.',
  missing_code: 'That link was incomplete. Request a new code below.',
  unavailable:
    'Something went wrong on our side. Wait a moment and try again.',
};

export interface AuthFailure {
  message?: string;
  status?: number;
  code?: string | null;
  name?: string;
}

const RATE_LIMIT_CODES = new Set([
  'over_email_send_rate_limit',
  'over_request_rate_limit',
  'over_sms_send_rate_limit',
]);

const NOT_INVITED_CODES = new Set([
  'otp_disabled',
  'signup_disabled',
  'user_not_found',
  'invite_not_found',
]);

const SERVER_CODES = new Set([
  'unexpected_failure',
  'request_timeout',
  'hook_timeout',
  'hook_timeout_after_retry',
]);

/** No session cookie, or the session was rejected. Not an outage. */
export function isAnonymousAuthError(error: AuthFailure): boolean {
  if (error.name === 'AuthSessionMissingError') return true;
  const message = (error.message ?? '').toLowerCase();
  if (message.includes('auth session missing')) return true;
  const code = error.code ?? '';
  if (
    code === 'session_not_found' ||
    code === 'session_expired' ||
    code === 'refresh_token_not_found' ||
    code === 'refresh_token_already_used' ||
    code === 'bad_jwt'
  ) {
    return true;
  }
  const status = error.status ?? 0;
  return status === 401 || status === 403;
}

/**
 * Auth or the network failed. The address the person typed is not the cause.
 * Expired codes are often HTTP 403, so status alone is not enough.
 */
export function isServerAuthFailure(error: AuthFailure): boolean {
  if (error.name === 'AuthRetryableFetchError') return true;
  if (SERVER_CODES.has(error.code ?? '')) return true;
  // Status 0 is a failed fetch. A missing status is not; callers omit it
  // for ordinary 4xx responses such as an expired code.
  if (error.status === 0) return true;
  if (typeof error.status === 'number' && error.status >= 500) return true;
  return false;
}

export type OtpSendKind = 'rate_limit' | 'not_invited' | 'invalid_email' | 'server';

export interface OtpSendFailure {
  kind: OtpSendKind;
  message: string;
  /** Seconds to wait before another send, when the server told us. */
  retryAfter: number | null;
}

const SEND_MESSAGES: Record<OtpSendKind, string> = {
  rate_limit: 'Too many codes were requested. Wait a minute, then try again.',
  not_invited:
    'That address is not on the roster, so we cannot email a code. Contact the front office if you believe you should have access.',
  invalid_email:
    'That email address does not look valid. Check the spelling and try again.',
  server:
    'We could not send a code just now. This is on our side. Wait a moment and try again.',
};

export function retryAfterSeconds(message: string | undefined): number | null {
  if (!message) return null;
  const match = message.match(/after\s+(\d+)\s+second/i);
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) return null;
  return seconds;
}

export function describeOtpSendError(error: AuthFailure): OtpSendFailure {
  const code = error.code ?? '';
  const status = error.status ?? 0;
  const message = (error.message ?? '').toLowerCase();

  if (
    status === 429 ||
    RATE_LIMIT_CODES.has(code) ||
    message.includes('rate limit') ||
    message.includes('only request this after')
  ) {
    return {
      kind: 'rate_limit',
      message: SEND_MESSAGES.rate_limit,
      retryAfter: retryAfterSeconds(error.message),
    };
  }

  if (
    NOT_INVITED_CODES.has(code) ||
    message.includes('signups not allowed') ||
    message.includes('user not found')
  ) {
    return {
      kind: 'not_invited',
      message: SEND_MESSAGES.not_invited,
      retryAfter: null,
    };
  }

  if (
    code === 'email_address_invalid' ||
    (code === 'validation_failed' && message.includes('email')) ||
    message.includes('invalid email') ||
    message.includes('unable to validate email address')
  ) {
    return {
      kind: 'invalid_email',
      message: SEND_MESSAGES.invalid_email,
      retryAfter: null,
    };
  }

  return {
    kind: 'server',
    message: SEND_MESSAGES.server,
    retryAfter: null,
  };
}

export function verifyCodeFailureMessage(error: AuthFailure): string {
  const code = error.code ?? '';
  const status = error.status ?? 0;
  const message = (error.message ?? '').toLowerCase();

  if (
    status === 429 ||
    RATE_LIMIT_CODES.has(code) ||
    message.includes('rate limit')
  ) {
    return 'Too many attempts. Wait a minute, then try again.';
  }
  if (isServerAuthFailure(error)) {
    return 'We could not check that code. This is on our side. Wait a moment and try again.';
  }
  if (code === 'otp_expired' || message.includes('expired')) {
    return 'That code has expired or was already used. Codes last about an hour. Send a new one.';
  }
  return 'That code did not match. Check the newest email, or send a new code.';
}
