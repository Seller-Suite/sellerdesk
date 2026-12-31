import {
  PROVIDER_READINESS_CHECK_KEYS,
  READINESS_CHECK_KEYS,
  RECEIPT_ERROR_CODES,
  type ReadinessCheckKey,
  type ReadinessCheckState,
  type ProviderVerification,
  type ReceiptErrorCode,
  type ReceiptHealth,
} from '@repo/contracts';

import { RECEIPT_BACKLOG_ATTENTION_SECONDS } from './constants';
import type { ReadinessConfig } from './types';

type Env = {
  META_APP_SECRET?: string;
  META_WEBHOOK_VERIFY_TOKEN?: string;
  INBOX_SECRETS_ENCRYPTION_KEY?: string;
  INBOX_LOOPS_ENABLED?: boolean;
};

/** Reduces the environment to presence flags so readiness can never echo a secret. */
export function readinessConfigFromEnv(env: Env): ReadinessConfig {
  return {
    webhookVerifyTokenSet: Boolean(env.META_WEBHOOK_VERIFY_TOKEN),
    appSecretSet: Boolean(env.META_APP_SECRET),
    secretsKeySet: Boolean(env.INBOX_SECRETS_ENCRYPTION_KEY),
    receiveLoopEnabled: env.INBOX_LOOPS_ENABLED === true,
  };
}

/** Maps a stored failure reason to the closed set, so unknown text is reported as `other` and never echoed. */
export function toReceiptErrorCode(value: string | null | undefined): ReceiptErrorCode {
  return RECEIPT_ERROR_CODES.find((code) => code === value) ?? 'other';
}

/** Picks the only fields a dead-receipt log line may carry: no identifiers, payload, or provider text. */
export function deadReceiptLogFields(
  receipt: { source: string; eventType: string; attempts: number },
  errorCode: string | null | undefined
) {
  return {
    source: receipt.source,
    eventType: receipt.eventType,
    errorCode: toReceiptErrorCode(errorCode),
    attempts: receipt.attempts,
  };
}

/** Turns a configuration flag into a check state. */
function flag(isReady: boolean): ReadinessCheckState {
  return isReady ? 'ok' : 'attention';
}

type ProviderStates = Record<(typeof PROVIDER_READINESS_CHECK_KEYS)[number], ReadinessCheckState>;

// Meta-side permissions and app review need live provider calls, which this read never makes, so they
// stay not_checked. Only a future live check may pass other states in.
const UNCHECKED_PROVIDER_STATES: ProviderStates = {
  providerPermissions: 'not_checked',
  appReview: 'not_checked',
};

/** Reports how many of the live Meta checks were evaluated ok; checks that were never run count as unverified. */
export function providerVerificationOf(checks: ReceiptHealth['checks']): ProviderVerification {
  const provider = checks.filter((check) =>
    PROVIDER_READINESS_CHECK_KEYS.some((key) => key === check.key)
  );
  const verified = provider.filter((check) => check.state === 'ok').length;
  if (verified === 0) return 'unverified';
  return verified === PROVIDER_READINESS_CHECK_KEYS.length ? 'verified' : 'partial';
}

/**
 * Derives every readiness check and an honest verdict. A failing local check is `attention`. When every
 * local check passes the verdict is `local_checks_passed`, and only a fully verified provider side may
 * make it `ready`, so unverified Meta checks can never read as ready.
 */
export function evaluateReadiness(
  config: ReadinessConfig,
  snapshot: Pick<ReceiptHealth, 'receipts' | 'channels'>,
  provider: ProviderStates = UNCHECKED_PROVIDER_STATES
): Pick<ReceiptHealth, 'checks' | 'overall' | 'providerVerification'> {
  const { receipts, channels } = snapshot;
  const age = receipts.oldestUnfinishedAgeSeconds;
  const states: Record<ReadinessCheckKey, ReadinessCheckState> = {
    webhookVerifyToken: flag(config.webhookVerifyTokenSet),
    appSecret: flag(config.appSecretSet),
    secretsEncryption: flag(config.secretsKeySet),
    receiveLoop: flag(config.receiveLoopEnabled),
    channelConnected: flag(channels.byStatus.connected > 0),
    receiptBacklog: flag(age === null || age <= RECEIPT_BACKLOG_ATTENTION_SECONDS),
    deadReceipts: flag(receipts.byStatus.dead === 0),
    ...provider,
  };
  const checks = READINESS_CHECK_KEYS.map((key) => ({ key, state: states[key] }));
  const providerVerification = providerVerificationOf(checks);
  const overall = checks.some((check) => check.state === 'attention')
    ? 'attention'
    : providerVerification === 'verified'
      ? 'ready'
      : 'local_checks_passed';
  return { checks, overall, providerVerification };
}
