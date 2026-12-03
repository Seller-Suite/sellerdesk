import { socialProviders } from '@repo/contracts';
import { z } from 'zod';

import { DEFAULT_WEB_ORIGIN } from '../constants';

const OPTIONAL_CREDENTIAL = z.string().trim().min(1).optional();
export const SOCIAL_PROVIDER_PREFIXES = socialProviders.map(
  (provider) => provider.toUpperCase() as Uppercase<typeof provider>
);

export const CREDENTIAL_NAMES = [
  ...SOCIAL_PROVIDER_PREFIXES.flatMap((prefix) => [
    `${prefix}_CLIENT_ID`,
    `${prefix}_CLIENT_SECRET`,
  ]),
  'NOVU_API_KEY',
];

export const ENV_SCHEMA = z.object({
  // OAuth callback paths are derived from the API origin.
  BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return url.origin === value.replace(/\/$/, '');
  }, 'BETTER_AUTH_URL must be an HTTP(S) origin'),
  BETTER_AUTH_SECRET: z.string().min(32),
  APP_SCHEME: z
    .string()
    .regex(/^[a-z][a-z0-9+.-]*$/)
    .default('expo-turbo-starter'),
  NOVU_API_KEY: OPTIONAL_CREDENTIAL,
  NOVU_VERIFICATION_WORKFLOW: z.string().trim().min(1).default('account-activation'),
  NOVU_PASSWORD_RESET_WORKFLOW: z.string().trim().min(1).default('password-reset'),
  GOOGLE_CLIENT_ID: OPTIONAL_CREDENTIAL,
  GOOGLE_CLIENT_SECRET: OPTIONAL_CREDENTIAL,
  FACEBOOK_CLIENT_ID: OPTIONAL_CREDENTIAL,
  FACEBOOK_CLIENT_SECRET: OPTIONAL_CREDENTIAL,
  LINKEDIN_CLIENT_ID: OPTIONAL_CREDENTIAL,
  LINKEDIN_CLIENT_SECRET: OPTIONAL_CREDENTIAL,
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  REDIS_RATE_LIMIT_PREFIX: z.string().trim().min(1).default('sellerdesk:rate-limit'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  AUTH_TRUSTED_PROXY_IP_HEADER: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  API_PORT: z.coerce.number().int().positive().default(3001),
  CORS_ORIGIN: z.string().default(DEFAULT_WEB_ORIGIN),
});
