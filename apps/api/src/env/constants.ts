import { z } from 'zod';

import { DEFAULT_WEB_ORIGIN, OAUTH_PROVIDER_IDS } from '../constants';

const OPTIONAL_CREDENTIAL = z.string().trim().min(1).optional();
const OPTIONAL_URL = z.url({ protocol: /^https?$/ }).optional();
const OPTIONAL_POSITIVE_INTEGER = z.coerce.number().int().positive().optional();
const ENV_FLAG = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');
const GRAPH_API_VERSION = z
  .string()
  .regex(/^v\d+\.\d+$/, 'META_GRAPH_API_VERSION must look like v23.0')
  .optional();

/** Inbox, Meta, secret and storage names that are optional until their feature ships; blank values count as unset. */
export const INBOX_OPTIONAL_NAMES = [
  'META_APP_ID',
  'META_APP_SECRET',
  'META_WEBHOOK_VERIFY_TOKEN',
  'META_GRAPH_API_VERSION',
  'INSTAGRAM_APP_ID',
  'INSTAGRAM_APP_SECRET',
  'INBOX_SECRETS_ENCRYPTION_KEY',
  'INBOX_SECRETS_KEY_ID',
  'INBOX_SECRETS_PREVIOUS_KEYS',
  'INBOX_LOOPS_ENABLED',
  'INBOX_OUTBOUND_SENDER_ENABLED',
  'ORDERS_CREATE_ENABLED',
  'ORDERS_MANUAL_CREATE_ENABLED',
  'CATALOG_WRITES_ENABLED',
  'STOCK_ADJUST_ENABLED',
  'INBOX_WINDOW_SAFETY_MARGIN_SECONDS',
  'INBOX_WINDOW_CLOSING_SOON_SECONDS',
  'INBOX_OUTBOX_STALE_AFTER_SECONDS',
  'INBOX_WEBHOOK_MAX_BYTES',
  'INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE',
  'INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE',
  'STORAGE_BUCKET',
  'STORAGE_ENDPOINT',
  'STORAGE_REGION',
  'STORAGE_ACCESS_KEY_ID',
  'STORAGE_SECRET_ACCESS_KEY',
  'STORAGE_FORCE_PATH_STYLE',
  'INBOX_ATTACHMENT_LIMITS',
  'INBOX_SIGNED_URL_TTL_SECONDS',
  'INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS',
  'PUBLIC_API_URL',
  'SELLERSET_WEB_URL',
  'SELLERDESK_WEB_URL',
] as const;

/** Canonical name of the public web app URL after the SellerSet rebrand. */
export const WEB_URL_ENV_NAME = 'SELLERSET_WEB_URL';

/** Legacy name of the public web app URL; still accepted so existing deployments keep working. */
export const LEGACY_WEB_URL_ENV_NAME = 'SELLERDESK_WEB_URL';

/** Names that must all be set once the inbox background loops are switched on. */
export const INBOX_REQUIRED_WHEN_ENABLED = [
  'META_APP_ID',
  'META_APP_SECRET',
  'META_WEBHOOK_VERIFY_TOKEN',
  'META_GRAPH_API_VERSION',
  'INBOX_SECRETS_ENCRYPTION_KEY',
  'INBOX_SECRETS_KEY_ID',
] as const;

/** Names the outbound sender needs on top of the loops: Graph version and the secret box. */
export const INBOX_REQUIRED_FOR_SENDER = [
  'META_GRAPH_API_VERSION',
  'INBOX_SECRETS_ENCRYPTION_KEY',
  'INBOX_SECRETS_KEY_ID',
] as const;

/** Names that are only meaningful together: setting one without the others is a configuration error. */
export const INBOX_REQUIRED_TOGETHER = [
  ['INBOX_SECRETS_ENCRYPTION_KEY', 'INBOX_SECRETS_KEY_ID'],
  ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'],
  ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'],
] as const;
export const SOCIAL_PROVIDER_PREFIXES = OAUTH_PROVIDER_IDS.map(
  (provider) => provider.toUpperCase() as Uppercase<typeof provider>
);

export const CREDENTIAL_NAMES = [
  ...SOCIAL_PROVIDER_PREFIXES.flatMap((prefix) => [
    `${prefix}_CLIENT_ID`,
    `${prefix}_CLIENT_SECRET`,
  ]),
  'MAILEROO_SENDING_KEY',
  'MAIL_FROM_EMAIL',
  'MAIL_FROM_NAME',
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
  MAILEROO_SENDING_KEY: OPTIONAL_CREDENTIAL,
  MAIL_FROM_EMAIL: z.email().optional(),
  MAIL_FROM_NAME: z.string().trim().min(1).default('SellerSet'),
  GOOGLE_CLIENT_ID: OPTIONAL_CREDENTIAL,
  GOOGLE_CLIENT_SECRET: OPTIONAL_CREDENTIAL,
  FACEBOOK_CLIENT_ID: OPTIONAL_CREDENTIAL,
  FACEBOOK_CLIENT_SECRET: OPTIONAL_CREDENTIAL,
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
  META_APP_ID: OPTIONAL_CREDENTIAL,
  META_APP_SECRET: OPTIONAL_CREDENTIAL,
  META_WEBHOOK_VERIFY_TOKEN: OPTIONAL_CREDENTIAL,
  META_GRAPH_API_VERSION: GRAPH_API_VERSION,
  INSTAGRAM_APP_ID: OPTIONAL_CREDENTIAL,
  INSTAGRAM_APP_SECRET: OPTIONAL_CREDENTIAL,
  INBOX_SECRETS_ENCRYPTION_KEY: OPTIONAL_CREDENTIAL,
  INBOX_SECRETS_KEY_ID: OPTIONAL_CREDENTIAL,
  INBOX_SECRETS_PREVIOUS_KEYS: OPTIONAL_CREDENTIAL,
  INBOX_LOOPS_ENABLED: ENV_FLAG,
  INBOX_OUTBOUND_SENDER_ENABLED: ENV_FLAG,
  ORDERS_CREATE_ENABLED: ENV_FLAG,
  ORDERS_MANUAL_CREATE_ENABLED: ENV_FLAG,
  CATALOG_WRITES_ENABLED: ENV_FLAG,
  STOCK_ADJUST_ENABLED: ENV_FLAG,
  INBOX_WINDOW_SAFETY_MARGIN_SECONDS: z.coerce.number().int().nonnegative().default(300),
  INBOX_WINDOW_CLOSING_SOON_SECONDS: z.coerce.number().int().nonnegative().default(7200),
  INBOX_OUTBOX_STALE_AFTER_SECONDS: z.coerce.number().int().positive().default(120),
  INBOX_WEBHOOK_MAX_BYTES: OPTIONAL_POSITIVE_INTEGER,
  INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE: OPTIONAL_POSITIVE_INTEGER,
  INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE: OPTIONAL_POSITIVE_INTEGER,
  STORAGE_BUCKET: OPTIONAL_CREDENTIAL,
  STORAGE_ENDPOINT: OPTIONAL_URL,
  STORAGE_REGION: OPTIONAL_CREDENTIAL,
  STORAGE_ACCESS_KEY_ID: OPTIONAL_CREDENTIAL,
  STORAGE_SECRET_ACCESS_KEY: OPTIONAL_CREDENTIAL,
  STORAGE_FORCE_PATH_STYLE: ENV_FLAG,
  INBOX_ATTACHMENT_LIMITS: OPTIONAL_CREDENTIAL,
  INBOX_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  PUBLIC_API_URL: OPTIONAL_URL,
  SELLERSET_WEB_URL: OPTIONAL_URL,
  SELLERDESK_WEB_URL: OPTIONAL_URL,
});
