import { OTP_EXPIRY_SECONDS } from '@repo/contracts';
import { z } from 'zod';

import type { AuthMailKind } from './types';

export const NOVU_TRIGGER_URL = 'https://api.novu.co/v1/events/trigger';
export const NOVU_TIMEOUT_MS = 5000;

export const RESULT_SCHEMA = z.object({
  data: z.object({ acknowledged: z.literal(true), status: z.literal('processed') }),
});

/** Whole minutes a code stays valid, as shown in the email body. */
export const OTP_EXPIRY_MINUTES = Math.round(OTP_EXPIRY_SECONDS / 60);

/** Subject and sentence opening for each code email; the code and expiry follow the opening. */
export const AUTH_CODE_MAIL_COPY: Record<AuthMailKind, { subject: string; lead: string }> = {
  verification: {
    subject: 'Your SellerDesk verification code',
    lead: 'Your SellerDesk verification code is',
  },
  passwordReset: {
    subject: 'Your SellerDesk password reset code',
    lead: 'Your SellerDesk password reset code is',
  },
};
