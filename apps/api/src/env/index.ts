import {
  CREDENTIAL_NAMES,
  ENV_SCHEMA,
  INBOX_OPTIONAL_NAMES,
  SOCIAL_PROVIDER_PREFIXES,
} from './constants';
import type { Env } from './types';
import { assertInboxEnv, resolveWebUrlAliases } from './utils';

/** Validates and normalizes the API environment at startup. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const trimmed = Object.fromEntries(
    [...CREDENTIAL_NAMES, ...INBOX_OPTIONAL_NAMES].map((name) => [
      name,
      source[name]?.trim() || undefined,
    ])
  );
  const env = ENV_SCHEMA.parse({
    ...source,
    ...trimmed,
    ...resolveWebUrlAliases(trimmed),
  });
  for (const provider of SOCIAL_PROVIDER_PREFIXES) {
    if (Boolean(env[`${provider}_CLIENT_ID`]) !== Boolean(env[`${provider}_CLIENT_SECRET`])) {
      throw new Error(`Configure both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET.`);
    }
  }
  if (Boolean(env.MAILEROO_SENDING_KEY) !== Boolean(env.MAIL_FROM_EMAIL)) {
    throw new Error('Configure both MAILEROO_SENDING_KEY and MAIL_FROM_EMAIL.');
  }
  assertInboxEnv(env);
  return env;
}
