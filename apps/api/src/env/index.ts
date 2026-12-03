import { CREDENTIAL_NAMES, ENV_SCHEMA, SOCIAL_PROVIDER_PREFIXES } from './constants';
import type { Env } from './types';

/** Validates and normalizes the API environment at startup. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const env = ENV_SCHEMA.parse({
    ...source,
    ...Object.fromEntries(
      CREDENTIAL_NAMES.map((name) => [name, source[name]?.trim() || undefined])
    ),
  });
  for (const provider of SOCIAL_PROVIDER_PREFIXES) {
    if (Boolean(env[`${provider}_CLIENT_ID`]) !== Boolean(env[`${provider}_CLIENT_SECRET`])) {
      throw new Error(`Configure both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET.`);
    }
  }
  return env;
}
