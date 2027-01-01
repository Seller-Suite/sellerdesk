import {
  READINESS_CHECK_KEYS,
  actorBoundReceiptHealthRequestSchema,
  actorBoundReceiptHealthResponseSchema,
  RECEIPT_ERROR_CODES,
  RECEIPT_HEALTH_RECENT_DEAD_LIMIT,
  receiptHealthSchema,
} from '../src';

const NOW = '2026-12-30T10:00:00.000Z';
const counts = (keys: readonly string[], value = 0) =>
  Object.fromEntries(keys.map((key) => [key, value]));

// Builds a minimal valid snapshot that each test then breaks in one way.
function snapshot() {
  return {
    workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
    generatedAt: NOW,
    overall: 'local_checks_passed' as const,
    providerVerification: 'unverified' as const,
    receipts: {
      byStatus: counts(['pending', 'processing', 'done', 'failed', 'dead']),
      byEventType: counts(['inbound_message', 'echo_message', 'message_status']),
      bySource: counts(['whatsapp', 'instagram']),
      failedByError: counts(RECEIPT_ERROR_CODES),
      deadByError: counts(RECEIPT_ERROR_CODES),
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: null,
    },
    recentDead: [],
    channels: {
      total: 0,
      byStatus: counts([
        'connecting',
        'connected',
        'reauthorization_required',
        'disconnected',
        'error',
      ]),
    },
    checks: READINESS_CHECK_KEYS.map((key) => ({
      key,
      state:
        key === 'providerPermissions' || key === 'appReview'
          ? ('not_checked' as const)
          : ('ok' as const),
    })),
  };
}

// The same snapshot with every provider check evaluated ok, so it may read verified and ready.
function verifiedSnapshot() {
  return {
    ...snapshot(),
    overall: 'ready' as const,
    providerVerification: 'verified' as const,
    checks: READINESS_CHECK_KEYS.map((key) => ({ key, state: 'ok' as const })),
  };
}

describe('receiptHealthSchema', () => {
  it('accepts a complete snapshot', () => {
    expect(receiptHealthSchema.safeParse(snapshot()).success).toBe(true);
  });

  it('rejects a verdict or verification that its provider checks do not support', () => {
    const withState = (key: string, state: 'ok' | 'attention' | 'not_checked') => ({
      ...verifiedSnapshot(),
      checks: verifiedSnapshot().checks.map((check) =>
        check.key === key ? { ...check, state } : check
      ),
    });
    const partial = withState('appReview', 'not_checked');
    const rejected = [
      { ...snapshot(), overall: 'ready' as const },
      { ...snapshot(), providerVerification: 'verified' as const },
      { ...snapshot(), providerVerification: 'partial' as const },
      { ...verifiedSnapshot(), providerVerification: 'partial' as const },
      { ...partial, overall: 'ready' as const, providerVerification: 'partial' as const },
      { ...partial, providerVerification: 'verified' as const },
    ];
    for (const body of rejected) {
      expect(receiptHealthSchema.safeParse(body).success).toBe(false);
    }
    expect(
      receiptHealthSchema.safeParse({
        ...partial,
        overall: 'local_checks_passed' as const,
        providerVerification: 'partial' as const,
      }).success
    ).toBe(true);
  });

  it('requires each closed check exactly once, so a duplicate cannot fake verification', () => {
    const base = verifiedSnapshot();
    const duplicated = {
      ...base,
      checks: base.checks.map((check) =>
        check.key === 'appReview'
          ? { key: 'providerPermissions' as const, state: 'ok' as const }
          : check
      ),
    };
    const missing = { ...base, checks: base.checks.filter((check) => check.key !== 'appReview') };
    const extra = {
      ...base,
      checks: [...base.checks, { key: 'appReview' as const, state: 'ok' as const }],
    };
    const empty = { ...base, checks: [] };
    for (const body of [duplicated, missing, extra, empty]) {
      expect(receiptHealthSchema.safeParse(body).success).toBe(false);
      expect(
        receiptHealthSchema.safeParse({
          ...body,
          overall: 'local_checks_passed',
          providerVerification: 'partial',
        }).success
      ).toBe(false);
    }
    const reordered = { ...base, checks: [...base.checks].reverse() };
    expect(receiptHealthSchema.safeParse(reordered).success).toBe(true);
  });

  it('keeps the verdict consistent with the local checks', () => {
    const attention = (body: ReturnType<typeof snapshot>, key: string) => ({
      ...body,
      checks: body.checks.map((check) =>
        check.key === key ? { ...check, state: 'attention' as const } : check
      ),
    });
    const failing = attention(snapshot(), 'deadReceipts');
    expect(receiptHealthSchema.safeParse(failing).success).toBe(false);
    expect(receiptHealthSchema.safeParse({ ...failing, overall: 'attention' }).success).toBe(true);
    expect(receiptHealthSchema.safeParse({ ...snapshot(), overall: 'attention' }).success).toBe(
      false
    );
    const failingVerified = attention(
      verifiedSnapshot() as unknown as ReturnType<typeof snapshot>,
      'appSecret'
    );
    expect(receiptHealthSchema.safeParse(failingVerified).success).toBe(false);
    const unevaluated = {
      ...snapshot(),
      checks: snapshot().checks.map((check) =>
        check.key === 'receiveLoop' ? { ...check, state: 'not_checked' as const } : check
      ),
    };
    expect(receiptHealthSchema.safeParse(unevaluated).success).toBe(false);
  });

  it('never accepts a bare ok verdict, and binds the body to a workspace id', () => {
    expect(receiptHealthSchema.safeParse({ ...snapshot(), overall: 'ok' }).success).toBe(false);
    expect(receiptHealthSchema.safeParse(verifiedSnapshot()).success).toBe(true);
    expect(
      receiptHealthSchema.safeParse({ ...snapshot(), providerVerification: 'checked' }).success
    ).toBe(false);
    expect(
      receiptHealthSchema.safeParse({ ...snapshot(), workspaceId: 'not-a-uuid' }).success
    ).toBe(false);
    const { workspaceId: omitted, ...withoutId } = snapshot();
    expect(omitted).toBeDefined();
    expect(receiptHealthSchema.safeParse(withoutId).success).toBe(false);
  });

  it('rejects any field outside the allowlist, at every level', () => {
    const top = { ...snapshot(), providerEventRef: 'wamid.canary' };
    const nested = snapshot();
    nested.receipts = { ...nested.receipts, payload: 'canary' } as typeof nested.receipts;
    const dead = {
      ...snapshot(),
      recentDead: [
        {
          source: 'whatsapp',
          eventType: 'inbound_message',
          errorCode: 'status_held',
          attempts: 6,
          receivedAt: NOW,
          parkedAt: NOW,
          idempotencyKey: 'canary',
        },
      ],
    };
    expect(receiptHealthSchema.safeParse(top).success).toBe(false);
    expect(receiptHealthSchema.safeParse(nested).success).toBe(false);
    expect(receiptHealthSchema.safeParse(dead).success).toBe(false);
  });

  it('rejects free-text error codes, negative counts and unknown states', () => {
    const text = snapshot();
    text.recentDead = [
      {
        source: 'whatsapp',
        eventType: 'inbound_message',
        errorCode: 'SQLSTATE 23505 secret',
        attempts: 1,
        receivedAt: NOW,
        parkedAt: NOW,
      },
    ] as unknown as typeof text.recentDead;
    const negative = snapshot();
    negative.receipts.byStatus = { ...negative.receipts.byStatus, dead: -1 };
    const state = snapshot();
    state.checks = [{ key: 'appSecret', state: 'broken' }] as unknown as typeof state.checks;
    expect(receiptHealthSchema.safeParse(text).success).toBe(false);
    expect(receiptHealthSchema.safeParse(negative).success).toBe(false);
    expect(receiptHealthSchema.safeParse(state).success).toBe(false);
  });

  it('bounds the dead list and requires every closed count', () => {
    const entry = {
      source: 'whatsapp' as const,
      eventType: 'inbound_message' as const,
      errorCode: 'other' as const,
      attempts: 6,
      receivedAt: NOW,
      parkedAt: NOW,
    };
    const full = { ...snapshot(), recentDead: Array(RECEIPT_HEALTH_RECENT_DEAD_LIMIT).fill(entry) };
    const over = {
      ...snapshot(),
      recentDead: Array(RECEIPT_HEALTH_RECENT_DEAD_LIMIT + 1).fill(entry),
    };
    const missing = snapshot();
    delete (missing.receipts.byStatus as Record<string, number>).dead;
    expect(receiptHealthSchema.safeParse(full).success).toBe(true);
    expect(receiptHealthSchema.safeParse(over).success).toBe(false);
    expect(receiptHealthSchema.safeParse(missing).success).toBe(false);
  });
});

describe('actor-bound receipt health contract', () => {
  const memberId = '11111111-1111-4111-8111-111111111111';
  it('permits exactly one UUID precondition and minimal attestation', () => {
    expect(
      actorBoundReceiptHealthRequestSchema.safeParse({ expectedMemberId: memberId }).success
    ).toBe(true);
    expect(
      actorBoundReceiptHealthResponseSchema.safeParse({ memberId, health: snapshot() }).success
    ).toBe(true);
    for (const input of [
      {},
      { expectedMemberId: 'x' },
      { expectedMemberId: memberId, userId: 'forged' },
      { expectedMemberId: memberId, sessionId: 'x' },
    ]) {
      expect(actorBoundReceiptHealthRequestSchema.safeParse(input).success).toBe(false);
    }
    for (const input of [
      { memberId, health: snapshot(), sessionId: 'forged' },
      { memberId: 'x', health: snapshot() },
      { memberId, health: { ...snapshot(), rawPayload: 'canary' } },
    ]) {
      expect(actorBoundReceiptHealthResponseSchema.safeParse(input).success).toBe(false);
    }
  });
});
