import { z } from 'zod';

import { UserRole } from './enums';

export const MIN_PASSWORD_LENGTH = 8;
export const passwordRequirements = `Use at least ${MIN_PASSWORD_LENGTH} characters, including an uppercase letter, a lowercase letter, a digit, and a special character.`;

export const newPasswordSchema = z
  .string()
  .regex(/\p{Lu}/u, passwordRequirements)
  .regex(/\p{Ll}/u, passwordRequirements)
  .regex(/\p{Nd}/u, passwordRequirements)
  .regex(/[\p{P}\p{S}]/u, passwordRequirements)
  .refine((password) => [...password].length >= MIN_PASSWORD_LENGTH, passwordRequirements);

export const emailAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address.'));

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,40}$/, 'Enter a valid username.');

export const createUserSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name is too long'),
  email: emailAddressSchema,
});

export const signupSchema = createUserSchema.extend({ password: newPasswordSchema });
export const authEmailSchema = z.object({ email: emailAddressSchema });

export const socialProviders = ['google', 'facebook', 'linkedin'] as const;
export type SocialProvider = (typeof socialProviders)[number];

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  createdAt: z.iso.datetime(),
  emailVerified: z.boolean(),
  role: z.enum(UserRole),
});

export type UserDto = z.infer<typeof userSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;
