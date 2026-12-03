import {
  authEmailSchema,
  createUserSchema,
  newPasswordSchema,
  socialProviders,
  usernameSchema,
} from '@repo/contracts';
import { z } from 'zod';

export const ERROR_CODES = {
  EMAIL_UNAVAILABLE: 'AUTH_EMAIL_UNAVAILABLE',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
} as const;

export const RESET_CALLBACK = '/reset-password';
const MAX_PASSWORD_LENGTH = 128;
const MAX_TOKEN_LENGTH = 256;
const MAX_CALLBACK_LENGTH = 2048;

const LOGIN_PASSWORD = z.string().min(1).max(MAX_PASSWORD_LENGTH);
const REMEMBER_ME = z.boolean().optional();

export const EMAIL_SIGN_IN_SCHEMA = authEmailSchema.extend({
  password: LOGIN_PASSWORD,
  rememberMe: REMEMBER_ME,
});

export const USERNAME_SIGN_IN_SCHEMA = z.object({
  username: usernameSchema,
  password: LOGIN_PASSWORD,
  rememberMe: REMEMBER_ME,
});

export const SOCIAL_AUTH_SCHEMA = z.object({
  provider: z.enum(socialProviders),
  callbackURL: z.string().max(MAX_CALLBACK_LENGTH).optional(),
  errorCallbackURL: z.string().max(MAX_CALLBACK_LENGTH).optional(),
});

export const PASSWORD_RESET_SCHEMA = z.object({
  token: z.string().min(1).max(MAX_TOKEN_LENGTH),
  newPassword: newPasswordSchema,
});

export const PASSWORD_CHANGE_SCHEMA = z.object({
  currentPassword: LOGIN_PASSWORD,
  newPassword: newPasswordSchema,
  revokeOtherSessions: z.boolean().optional(),
});

export const PROFILE_UPDATE_SCHEMA = createUserSchema.pick({ name: true });
