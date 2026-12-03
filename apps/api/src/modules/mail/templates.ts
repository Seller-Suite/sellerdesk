import { AUTH_CODE_MAIL_COPY, OTP_EXPIRY_MINUTES } from './constants';
import type { AuthMailKind } from './types';

/** Builds the Novu payload for a code email: the bare code, a subject, and a plain-text body. */
export function buildAuthCodeMailPayload(kind: AuthMailKind, code: string) {
  const { subject, lead } = AUTH_CODE_MAIL_COPY[kind];
  return {
    code,
    subject,
    text: `${lead} ${code}. It expires in ${OTP_EXPIRY_MINUTES} minutes.`,
  };
}
