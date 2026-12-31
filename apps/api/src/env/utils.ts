import {
  INBOX_REQUIRED_FOR_SENDER,
  INBOX_REQUIRED_TOGETHER,
  INBOX_REQUIRED_WHEN_ENABLED,
} from './constants';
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

/** Reports whether the outbound sender is explicitly on; it never starts from the loops switch alone. */
export function isOutboundSenderEnabled(
  env: Pick<Env, 'INBOX_LOOPS_ENABLED' | 'INBOX_OUTBOUND_SENDER_ENABLED'>
) {
  return env.INBOX_LOOPS_ENABLED && env.INBOX_OUTBOUND_SENDER_ENABLED;
}

/** Reports whether live order creation is explicitly on; it is off unless ORDERS_CREATE_ENABLED=true. */
export function isOrderCreateEnabled(env: Pick<Env, 'ORDERS_CREATE_ENABLED'>) {
  return env.ORDERS_CREATE_ENABLED;
}

/** Reports whether manual order creation is explicitly on; it is off unless ORDERS_MANUAL_CREATE_ENABLED=true, whatever the shared order-write gate says. */
export function isManualOrderCreateEnabled(env: Pick<Env, 'ORDERS_MANUAL_CREATE_ENABLED'>) {
  return env.ORDERS_MANUAL_CREATE_ENABLED;
}

/** Reports whether live product creation is explicitly on; it is off unless CATALOG_WRITES_ENABLED=true. */
export function isCatalogWritesEnabled(env: Pick<Env, 'CATALOG_WRITES_ENABLED'>) {
  return env.CATALOG_WRITES_ENABLED;
}

/** Reports whether manual stock adjustment is explicitly on; it is off unless STOCK_ADJUST_ENABLED=true, independent of product creation. */
export function isStockAdjustEnabled(env: Pick<Env, 'STOCK_ADJUST_ENABLED'>) {
  return env.STOCK_ADJUST_ENABLED;
}

/** Fails with the names that are missing when an inbox feature is on or when a group of names is only partly set. */
export function assertInboxEnv(env: Env) {
  for (const group of INBOX_REQUIRED_TOGETHER) {
    const configured = group.filter((name) => Boolean(env[name]));
    if (configured.length > 0 && configured.length < group.length) {
      throw new Error(`Configure all of ${group.join(', ')} together.`);
    }
  }
  if (env.INBOX_OUTBOUND_SENDER_ENABLED) {
    if (!isInboxEnabled(env)) {
      throw new Error('INBOX_OUTBOUND_SENDER_ENABLED requires INBOX_LOOPS_ENABLED.');
    }
    const absent = INBOX_REQUIRED_FOR_SENDER.filter((name) => !env[name]);
    if (absent.length > 0) {
      throw new Error(
        `INBOX_OUTBOUND_SENDER_ENABLED is on but these names are not set: ${absent.join(', ')}.`
      );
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
