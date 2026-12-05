import { INBOX_REQUIRED_TOGETHER, INBOX_REQUIRED_WHEN_ENABLED } from './constants';
import type { Env } from './types';

/** Splits the configured list into non-empty browser origins. */
export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/** Reports whether the inbox background loops (the kill switch) are switched on. */
export function isInboxEnabled(env: Pick<Env, 'INBOX_LOOPS_ENABLED'>) {
  return env.INBOX_LOOPS_ENABLED;
}

/** Fails with the names that are missing when an inbox feature is on or when a group of names is only partly set. */
export function assertInboxEnv(env: Env) {
  for (const group of INBOX_REQUIRED_TOGETHER) {
    const configured = group.filter((name) => Boolean(env[name]));
    if (configured.length > 0 && configured.length < group.length) {
      throw new Error(`Configure all of ${group.join(', ')} together.`);
    }
  }
  if (isInboxEnabled(env)) {
    const missing = INBOX_REQUIRED_WHEN_ENABLED.filter((name) => !env[name]);
    if (missing.length > 0) {
      throw new Error(
        `INBOX_LOOPS_ENABLED is on but these names are not set: ${missing.join(', ')}.`
      );
    }
  }
}
