import { type ReceiptHealth, READINESS_CHECK_KEYS, receiptHealthSchema } from '@repo/contracts';

import { RECEIPT_BACKLOG_ATTENTION_SECONDS } from '../../../../src/modules/inbox/readiness/constants';
import type { ReadinessConfig } from '../../../../src/modules/inbox/readiness/types';
import {
  deadReceiptLogFields,
  evaluateReadiness,
  providerVerificationOf,
  readinessConfigFromEnv,
  toReceiptErrorCode,
} from '../../../../src/modules/inbox/readiness/utils';

const READY: ReadinessConfig = {
  webhookVerifyTokenSet: true,
  appSecretSet: true,
  secretsKeySet: true,
  receiveLoopEnabled: true,
};

// Builds the counts the evaluator reads, healthy unless a test overrides a part.
function counts(
  overrides: { dead?: number; age?: number | null; connected?: number } = {}
): Pick<ReceiptHealth, 'receipts' | 'channels'> {
  return {
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 3, failed: 0, dead: overrides.dead ?? 0 },
      byEventType: { inbound_message: 0, echo_message: 0, message_status: 0 },
      bySource: { whatsapp: 0, instagram: 0 },
      failedByError: {
        invalid_receipt: 0,
        lease_expired: 0,
        status_held: 0,
        identity_held: 0,
        other: 0,
      },
      deadByError: {
        invalid_receipt: 0,
        lease_expired: 0,
        status_held: 0,
        identity_held: 0,
        other: 0,
      },
      oldestUnfinishedAgeSeconds: overrides.age === undefined ? null : overrides.age,
      lastProcessedAt: null,
    },
    channels: {
      total: 1,
      byStatus: {
        connecting: 0,
        connected: overrides.connected ?? 1,
        reauthorization_required: 0,
        disconnected: 0,
        error: 0,
      },
    },
  };
}

const stateOf = (result: ReturnType<typeof evaluateReadiness>, key: string) =>
  result.checks.find((check) => check.key === key)?.state;

describe('evaluateReadiness', () => {
  it('passes only locally when configured and healthy: Meta stays unverified and never reads as ready', () => {
    const result = evaluateReadiness(READY, counts());
    expect(result.overall).toBe('local_checks_passed');
    expect(result.providerVerification).toBe('unverified');
    expect(result.checks.map((check) => check.key)).toEqual([...READINESS_CHECK_KEYS]);
    expect(stateOf(result, 'providerPermissions')).toBe('not_checked');
    expect(stateOf(result, 'appReview')).toBe('not_checked');
  });

  it.each([
    ['webhookVerifyToken', { webhookVerifyTokenSet: false }],
    ['appSecret', { appSecretSet: false }],
    ['secretsEncryption', { secretsKeySet: false }],
    ['receiveLoop', { receiveLoopEnabled: false }],
  ])('asks for attention when %s is not configured', (key, patch) => {
    const result = evaluateReadiness({ ...READY, ...patch }, counts());
    expect(stateOf(result, key)).toBe('attention');
    expect(result.overall).toBe('attention');
  });

  it('only calls the snapshot ready once every live Meta check was evaluated ok', () => {
    const ok = { providerPermissions: 'ok', appReview: 'ok' } as const;
    const some = { providerPermissions: 'ok', appReview: 'not_checked' } as const;
    expect(evaluateReadiness(READY, counts(), ok)).toMatchObject({
      overall: 'ready',
      providerVerification: 'verified',
    });
    expect(evaluateReadiness(READY, counts(), some)).toMatchObject({
      overall: 'local_checks_passed',
      providerVerification: 'partial',
    });
    expect(
      evaluateReadiness(READY, counts(), { providerPermissions: 'attention', appReview: 'ok' })
    ).toMatchObject({ overall: 'attention', providerVerification: 'partial' });
    expect(providerVerificationOf([{ key: 'appSecret', state: 'ok' }])).toBe('unverified');
    // A failing local check outranks verified provider checks.
    expect(evaluateReadiness({ ...READY, appSecretSet: false }, counts(), ok).overall).toBe(
      'attention'
    );
  });

  it('flags a dead receipt, a stale backlog and a missing connected channel', () => {
    expect(stateOf(evaluateReadiness(READY, counts({ dead: 1 })), 'deadReceipts')).toBe(
      'attention'
    );
    expect(stateOf(evaluateReadiness(READY, counts({ connected: 0 })), 'channelConnected')).toBe(
      'attention'
    );
    const stale = evaluateReadiness(READY, counts({ age: RECEIPT_BACKLOG_ATTENTION_SECONDS + 1 }));
    expect(stateOf(stale, 'receiptBacklog')).toBe('attention');
    const edge = evaluateReadiness(READY, counts({ age: RECEIPT_BACKLOG_ATTENTION_SECONDS }));
    expect(stateOf(edge, 'receiptBacklog')).toBe('ok');
  });
});

describe('readinessConfigFromEnv', () => {
  it('keeps presence flags only and treats blanks and an unset switch as off', () => {
    const config = readinessConfigFromEnv({
      META_APP_SECRET: 'secret-canary',
      META_WEBHOOK_VERIFY_TOKEN: '',
      INBOX_SECRETS_ENCRYPTION_KEY: 'key-canary',
      INBOX_LOOPS_ENABLED: true,
    });
    expect(config).toEqual({
      webhookVerifyTokenSet: false,
      appSecretSet: true,
      secretsKeySet: true,
      receiveLoopEnabled: true,
    });
    expect(JSON.stringify(config)).not.toContain('canary');
    expect(readinessConfigFromEnv({}).receiveLoopEnabled).toBe(false);
  });
});

describe('failure reasons and dead-receipt log fields', () => {
  it('passes known codes and reports anything else as other', () => {
    expect(toReceiptErrorCode('status_held')).toBe('status_held');
    expect(toReceiptErrorCode('lease_expired')).toBe('lease_expired');
    expect(toReceiptErrorCode('duplicate key value violates unique constraint')).toBe('other');
    expect(toReceiptErrorCode(null)).toBe('other');
    expect(toReceiptErrorCode(undefined)).toBe('other');
  });

  it('carries only source, event type, closed code and attempts', () => {
    const fields = deadReceiptLogFields(
      {
        source: 'whatsapp',
        eventType: 'inbound_message',
        attempts: 6,
        ...{ phone: '919999999999' },
      },
      'invalid_receipt'
    );
    expect(fields).toEqual({
      source: 'whatsapp',
      eventType: 'inbound_message',
      errorCode: 'invalid_receipt',
      attempts: 6,
    });
    expect(
      deadReceiptLogFields({ source: 'whatsapp', eventType: 'x', attempts: 1 }, 'raw text')
        .errorCode
    ).toBe('other');
  });
});

describe('evaluateReadiness against the contract', () => {
  const providers = [
    { providerPermissions: 'not_checked', appReview: 'not_checked' },
    { providerPermissions: 'ok', appReview: 'not_checked' },
    { providerPermissions: 'ok', appReview: 'ok' },
    { providerPermissions: 'attention', appReview: 'ok' },
  ] as const;

  it.each(providers.flatMap((provider) => [true, false].map((healthy) => [provider, healthy])))(
    'always yields a body the contract accepts, so no combination can read as falsely ready',
    (provider, healthy) => {
      const config = { ...READY, appSecretSet: healthy as boolean };
      const base = counts();
      const evaluated = evaluateReadiness(config, base, provider as (typeof providers)[number]);
      const body = {
        ...evaluated,
        workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
        generatedAt: '2026-12-30T10:00:00.000Z',
        ...base,
        recentDead: [],
      };
      expect(receiptHealthSchema.safeParse(body).success).toBe(true);
    }
  );
});
