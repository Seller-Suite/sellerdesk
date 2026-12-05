import { z } from 'zod';

import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  OTP_LENGTH,
  UNDELIVERABLE_EMAIL_SUFFIX,
} from './constants';
import { UserRole } from './enums';

export const INVALID_EMAIL_MESSAGE = 'Enter a valid email address.';
export const PASSWORD_POLICY_MESSAGE = 'Use at least 8 characters, including a letter and number.';
export const PASSWORD_MAX_LENGTH_MESSAGE = 'Use at most 128 characters.';
export const PASSWORD_MISMATCH_MESSAGE = 'Passwords do not match.';
export const VERIFICATION_CODE_MESSAGE = 'Enter the 6-digit code.';
export const SIGN_IN_IDENTIFIER_REQUIRED_MESSAGE = 'Enter your email or username.';
export const SIGN_IN_PASSWORD_REQUIRED_MESSAGE = 'Enter your password.';
export const INVALID_IDENTIFIER_MESSAGE = 'Enter a valid email address or username.';

/** Same text as PASSWORD_POLICY_MESSAGE; kept so existing imports keep working. */
export const passwordRequirements = PASSWORD_POLICY_MESSAGE;

const VERIFICATION_CODE_PATTERN = new RegExp(`^\\d{${OTP_LENGTH}}$`);

/** Accepts a password of 8 to 128 characters that contains at least one letter and one digit. */
export const newPasswordSchema = z
  .string()
  .max(MAX_PASSWORD_LENGTH, PASSWORD_MAX_LENGTH_MESSAGE)
  .refine((password) => [...password].length >= MIN_PASSWORD_LENGTH, PASSWORD_POLICY_MESSAGE)
  .regex(/\p{L}/u, PASSWORD_POLICY_MESSAGE)
  .regex(/\p{Nd}/u, PASSWORD_POLICY_MESSAGE);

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

/** Input for the sign-in form. An identifier containing "@" is an email; anything else is a username. */
export const signInIdentifierSchema = z
  .string()
  .trim()
  .min(1, SIGN_IN_IDENTIFIER_REQUIRED_MESSAGE)
  .transform((identifier, ctx) => {
    if (identifier.includes('@')) {
      const email = emailAddressSchema.safeParse(identifier);
      if (email.success) return { method: 'email' as const, email: email.data };
      ctx.addIssue({ code: 'custom', message: INVALID_EMAIL_MESSAGE, input: identifier });
      return z.NEVER;
    }

    const username = usernameSchema.safeParse(identifier);
    if (username.success) return { method: 'username' as const, username: username.data };
    ctx.addIssue({ code: 'custom', message: INVALID_IDENTIFIER_MESSAGE, input: identifier });
    return z.NEVER;
  });

export const signInSchema = z.object({
  identifier: signInIdentifierSchema,
  password: z.string().min(1, SIGN_IN_PASSWORD_REQUIRED_MESSAGE),
});

export type SignInInput = z.input<typeof signInSchema>;
export type SignInCredentials = z.output<typeof signInSchema>;

/** Sign-up input. The display name is optional; when it is absent the server derives one from the email. */
export const signUpSchema = z.object({
  email: emailAddressSchema,
  password: newPasswordSchema,
  displayName: z.string().trim().max(100, 'Name is too long').optional(),
});

export type SignUpInput = z.infer<typeof signUpSchema>;

/** A 6-digit email verification or password recovery code. */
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
export const verifyRecoveryCodeSchema = emailCodeSchema;

export const authEmailSchema = z.object({ email: emailAddressSchema });
export const forgotPasswordSchema = authEmailSchema;

/** Recovery completion: the code, the new password, and a confirmation that must match it. */
export const resetPasswordSchema = z
  .object({
    email: emailAddressSchema,
    code: verificationCodeSchema,
    newPassword: newPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((input) => input.newPassword === input.confirmPassword, {
    message: PASSWORD_MISMATCH_MESSAGE,
    path: ['confirmPassword'],
  });

export type ResetPasswordInput = z.input<typeof resetPasswordSchema>;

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
