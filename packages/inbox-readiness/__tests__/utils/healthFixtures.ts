import {
  READINESS_CHECK_KEYS,
  type Permission,
  type ReadinessCheckKey,
  type ReadinessCheckState,
  type ReceiptHealth,
} from '@repo/contracts';

import type { ReadinessScope } from '../../src/types';

export const USER_ID = 'user-1';
export const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const NOW = '2026-12-30T10:00:00.000Z';

export const OTHER_WORKSPACE_ID = '9a1d2c3e-5b64-4f70-8e8b-2d3c4e5f6a71';

export const ADMIN_SCOPE: ReadinessScope = {
  userId: USER_ID,
  sessionId: 'session-1',
  clientRevision: 0,
  workspaceId: WORKSPACE_ID,
  memberId: '11111111-1111-4111-8111-111111111111',
  role: 'admin',
  permissions: ['channels.manage', 'inbox.read'] satisfies Permission[],
};

const NO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};

/** Every closed check exactly once: local checks ok and provider checks not checked, unless overridden. */
export function buildChecks(
  overrides: Partial<Record<ReadinessCheckKey, ReadinessCheckState>> = {}
): ReceiptHealth['checks'] {
  return READINESS_CHECK_KEYS.map((key) => ({
    key,
    state:
      overrides[key] ??
      (key === 'providerPermissions' || key === 'appReview' ? 'not_checked' : 'ok'),
  }));
}

/** A synthetic, healthy snapshot; tests override the parts they care about. */
export function buildHealth(overrides: Partial<ReceiptHealth> = {}): ReceiptHealth {
  return {
    workspaceId: WORKSPACE_ID,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 12, failed: 0, dead: 0 },
      byEventType: { inbound_message: 9, echo_message: 0, message_status: 3 },
      bySource: { whatsapp: 12, instagram: 0 },
      failedByError: NO_CODES,
      deadByError: NO_CODES,
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: NOW,
    },
    recentDead: [],
    channels: {
      total: 1,
      byStatus: {
        connecting: 0,
        connected: 1,
        reauthorization_required: 0,
        disconnected: 0,
        error: 0,
      },
    },
    checks: buildChecks(),
    ...overrides,
  };
}

/** A snapshot with two dead receipts, a stuck backlog and a failing check. */
export function buildUnhealthy(): ReceiptHealth {
  const base = buildHealth();
  return buildHealth({
    overall: 'attention',
    receipts: {
      ...base.receipts,
      byStatus: { pending: 0, processing: 0, done: 4, failed: 1, dead: 2 },
      oldestUnfinishedAgeSeconds: 5400,
      lastProcessedAt: null,
    },
    recentDead: [
      {
        source: 'whatsapp',
        eventType: 'message_status',
        errorCode: 'status_held',
        attempts: 6,
        receivedAt: NOW,
        parkedAt: NOW,
      },
      {
        source: 'whatsapp',
        eventType: 'inbound_message',
        errorCode: 'other',
        attempts: 6,
        receivedAt: NOW,
        parkedAt: NOW,
      },
    ],
    channels: {
      total: 2,
      byStatus: {
        connecting: 0,
        connected: 1,
        reauthorization_required: 1,
        disconnected: 0,
        error: 0,
      },
    },
    checks: buildChecks({ webhookVerifyToken: 'attention', deadReceipts: 'attention' }),
  });
}
