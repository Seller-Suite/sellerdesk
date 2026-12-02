import { z } from 'zod';

const optionalCredential = z.string().trim().min(1).optional();
const credentialNames = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'FACEBOOK_CLIENT_ID',
  'FACEBOOK_CLIENT_SECRET',
  'LINKEDIN_CLIENT_ID',
  'LINKEDIN_CLIENT_SECRET',
  'NOVU_API_KEY',
] as const;

const envSchema = z.object({
  BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return url.origin === value.replace(/\/$/, '');
  }, 'BETTER_AUTH_URL must be an HTTP(S) origin'),
  BETTER_AUTH_SECRET: z.string().min(32),
  APP_SCHEME: z
    .string()
    .regex(/^[a-z][a-z0-9+.-]*$/)
    .default('expo-turbo-starter'),
  NOVU_API_KEY: optionalCredential,
  NOVU_VERIFICATION_WORKFLOW: z.string().trim().min(1).default('account-activation'),
  NOVU_PASSWORD_RESET_WORKFLOW: z.string().trim().min(1).default('password-reset'),
  GOOGLE_CLIENT_ID: optionalCredential,
  GOOGLE_CLIENT_SECRET: optionalCredential,
  FACEBOOK_CLIENT_ID: optionalCredential,
  FACEBOOK_CLIENT_SECRET: optionalCredential,
  LINKEDIN_CLIENT_ID: optionalCredential,
  LINKEDIN_CLIENT_SECRET: optionalCredential,
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  AUTH_TRUSTED_PROXY_IP_HEADER: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  API_PORT: z.coerce.number().int().positive().default(3001),
  CORS_ORIGIN: z.string().default('http://localhost:8081'),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const env = envSchema.parse({
    ...source,
    ...Object.fromEntries(credentialNames.map((name) => [name, source[name]?.trim() || undefined])),
  });
  for (const provider of ['GOOGLE', 'FACEBOOK', 'LINKEDIN'] as const) {
    if (Boolean(env[`${provider}_CLIENT_ID`]) !== Boolean(env[`${provider}_CLIENT_SECRET`])) {
      throw new Error(`Configure both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET.`);
    }
  }
  return env;
}

export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
