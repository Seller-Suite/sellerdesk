import { AUTH_CODE_MAIL_COPY, OTP_EXPIRY_MINUTES } from './constants';
import type { AuthMailKind } from './types';

/** Builds the subject and plain-text body for an authentication code. */
export function buildAuthCodeMail(kind: AuthMailKind, code: string) {
  const { subject, lead } = AUTH_CODE_MAIL_COPY[kind];
  return {
    subject,
    text: `${lead} ${code}. It expires in ${OTP_EXPIRY_MINUTES} minutes.`,
  };
}
