import {
  AUTH_VALIDATION_ERROR_CODE,
  authEmailSchema,
  MAX_PASSWORD_LENGTH,
  newPasswordSchema,
  socialProviders,
  usernameSchema,
} from '@repo/contracts';
import { z } from 'zod';

import { MAX_DISPLAY_NAME_LENGTH } from '../constants';

export const ERROR_CODES = {
  VALIDATION_ERROR: AUTH_VALIDATION_ERROR_CODE,
} as const;

/** Field key for a validation issue that has no path, such as a body that is not a JSON object. */
export const ROOT_FIELD_KEY = 'body';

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

export const PASSWORD_CHANGE_SCHEMA = z.object({
  currentPassword: LOGIN_PASSWORD,
  newPassword: newPasswordSchema,
  revokeOtherSessions: z.boolean().optional(),
});

/** Profile updates accept only the display name; the username stays server-generated. */
export const PROFILE_UPDATE_SCHEMA = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(MAX_DISPLAY_NAME_LENGTH, 'Name is too long'),
});
