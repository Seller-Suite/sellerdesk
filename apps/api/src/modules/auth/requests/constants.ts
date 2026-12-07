import { AUTH_VALIDATION_ERROR_CODE, authEmailSchema, socialProviders } from '@repo/contracts';
import { z } from 'zod';

import { OTP_PURPOSE } from '../otp/constants';
import { MAX_DISPLAY_NAME_LENGTH } from '../constants';

export const ERROR_CODES = {
  VALIDATION_ERROR: AUTH_VALIDATION_ERROR_CODE,
} as const;

/** Field key for a validation issue that has no path, such as a body that is not a JSON object. */
export const ROOT_FIELD_KEY = 'body';

const MAX_CALLBACK_LENGTH = 2048;

export const SOCIAL_AUTH_SCHEMA = z.object({
  provider: z.enum(socialProviders),
  callbackURL: z.string().max(MAX_CALLBACK_LENGTH).optional(),
  errorCallbackURL: z.string().max(MAX_CALLBACK_LENGTH).optional(),
});

/** Profile updates accept only the display name; the username stays server-generated. */
export const PROFILE_UPDATE_SCHEMA = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(MAX_DISPLAY_NAME_LENGTH, 'Name is too long'),
});

/** Defaults older verification clients to the standalone verification purpose. */
export const SEND_CODE_SCHEMA = authEmailSchema.extend({
  type: z
    .enum([OTP_PURPOSE.SIGN_IN, OTP_PURPOSE.EMAIL_VERIFICATION])
    .default(OTP_PURPOSE.EMAIL_VERIFICATION),
});
