import { z } from 'zod';

import { OTP_LENGTH, UNDELIVERABLE_EMAIL_SUFFIX } from './constants';
import { UserRole } from './enums';

export const INVALID_EMAIL_MESSAGE = 'Enter a valid email address.';
export const VERIFICATION_CODE_MESSAGE = 'Enter the 6-digit code.';

const VERIFICATION_CODE_PATTERN = new RegExp(`^\\d{${OTP_LENGTH}}$`);

/** Reports whether an address is under the reserved ".invalid" suffix, so it is a placeholder that can never receive mail. */
export function isUndeliverableEmail(email: string) {
  return email.trim().toLowerCase().endsWith(UNDELIVERABLE_EMAIL_SUFFIX);
}

// Placeholder addresses are server-generated, so user-supplied input never accepts them.
export const emailAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(
    z.email(INVALID_EMAIL_MESSAGE).refine((email) => !isUndeliverableEmail(email), {
      message: INVALID_EMAIL_MESSAGE,
    })
  );

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,40}$/, 'Enter a valid username.');

/** A six-digit email code. */
export const verificationCodeSchema = z
  .string()
  .trim()
  .regex(VERIFICATION_CODE_PATTERN, VERIFICATION_CODE_MESSAGE);

/** An email address together with the code sent to it. */
export const emailCodeSchema = z.object({
  email: emailAddressSchema,
  code: verificationCodeSchema,
});

export const verifyEmailCodeSchema = emailCodeSchema;

export const authEmailSchema = z.object({ email: emailAddressSchema });

/** Social providers the contracts recognise. The API lists only providers that have credentials configured. */
export const socialProviders = ['google', 'facebook'] as const;
export type SocialProvider = (typeof socialProviders)[number];

export const userSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  createdAt: z.iso.datetime(),
  emailVerified: z.boolean(),
  role: z.enum(UserRole),
});

export type UserDto = z.infer<typeof userSchema>;

/** Error envelope every API error uses; retryAfterSeconds and fields appear only when the failure carries them. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryAfterSeconds: z.number().int().positive().optional(),
    fields: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;
