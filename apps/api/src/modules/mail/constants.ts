import { OTP_EXPIRY_SECONDS } from '@repo/contracts';
import { z } from 'zod';

import type { AuthMailKind } from './types';

export const MAILEROO_SEND_URL = 'https://smtp.maileroo.com/api/v2/emails';
export const MAIL_TIMEOUT_MS = 5000;

export const RESULT_SCHEMA = z.object({
  success: z.literal(true),
  data: z.object({ reference_id: z.string().min(1) }),
});

/** Whole minutes a code stays valid, as shown in the email body. */
export const OTP_EXPIRY_MINUTES = Math.round(OTP_EXPIRY_SECONDS / 60);

/** Subject and sentence opening for each code email; the code and expiry follow the opening. */
export const AUTH_CODE_MAIL_COPY: Record<AuthMailKind, { subject: string; lead: string }> = {
  verification: {
    subject: 'Your SellerDesk verification code',
    lead: 'Your SellerDesk verification code is',
  },
  signIn: {
    subject: 'Your SellerDesk sign-in code',
    lead: 'Your SellerDesk sign-in code is',
  },
};
