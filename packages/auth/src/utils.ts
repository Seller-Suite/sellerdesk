import {
  AUTH_ERROR_CODES,
  AUTH_ERROR_MESSAGES,
  OTP_LENGTH,
  type AuthErrorCode,
  type SocialProvider,
} from '@repo/contracts';

import { SOCIAL_PROVIDER_LABELS } from './components/socialSignInRow/constants';
import { AUTH_NETWORK_ERROR_MESSAGE } from './constants';
import type { AuthActionError } from './types';

/** Shared copy that replaces the contracts text for specific codes on every screen. */
const SHARED_ERROR_OVERRIDES: Partial<Record<AuthErrorCode, string>> = {
  [AUTH_ERROR_CODES.NETWORK_ERROR]: AUTH_NETWORK_ERROR_MESSAGE,
};

/** Formats whole seconds as mm:ss for countdown labels; negative values count as zero. */
export function formatCountdown(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Formats a minute count with the matching noun, for example "1 minute" or "15 minutes". */
export function formatMinutes(minutes: number): string {
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Converts seconds to whole minutes rounded up, so a partial minute still reads as a full one. */
export function wholeMinutesRoundedUp(totalSeconds: number): number {
  return Math.ceil(Math.max(0, totalSeconds) / 60);
}

/** Keeps only the digits of pasted or autofilled text, capped at the verification code length. */
export function sanitizeCodeDigits(text: string): string {
  return text.replace(/\D/g, '').slice(0, OTP_LENGTH);
}

/** Picks the visible message for an auth error: screen override, then shared copy, then the contracts text. */
export function describeAuthError(
  error: AuthActionError,
  overrides: Partial<Record<AuthErrorCode, string>> = {}
): string {
  return (
    overrides[error.code] ?? SHARED_ERROR_OVERRIDES[error.code] ?? AUTH_ERROR_MESSAGES[error.code]
  );
}

/** Converts a Zod safeParse result into a react-hook-form validation result. */
export function toFieldValidation(result: {
  success: boolean;
  error?: { issues: readonly { message: string }[] };
}): true | string {
  return result.success ? true : (result.error?.issues[0]?.message ?? 'Enter a valid value.');
}

/** Press handler for links whose destination pages do not exist yet; it intentionally does nothing. */
export function ignoreInertLinkPress(): void {
  // Placeholder: the Terms, Privacy, Help and Contact pages are not built yet.
}

/** Banner text for a social provider with no sign-in configured; it points the person to email sign-in. */
export function describeProviderUnavailable(provider: SocialProvider): string {
  return `${SOCIAL_PROVIDER_LABELS[provider]} sign-in isn’t available yet. Use your email instead.`;
}
