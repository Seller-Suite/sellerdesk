import {
  OPERATION_RECOVERY_KINDS,
  isTerminalOperationRecoveryStatus,
  operationRecoveryFingerprintPreimage,
  operationRecoveryPrepareRequestSchema,
  operationRecoveryReconcileRequestSchema,
  operationRecoveryResponseSchema,
  operationRecoveryTokenSchema,
} from '../src/operationRecovery';

const operationId = 'e0c07419-4c56-40a4-8b3e-06b9dd7a32b1';
const fingerprint = 'a'.repeat(64);
const workspaceId = '25068f38-0b0e-4d0d-9828-e960fa381c09';
const memberId = '885bba0c-77d1-4efa-8c9d-50537b45bc93';
const token = { operationId, fingerprint };
const reconcile = { ...token, expectedMemberId: memberId };
const known = { ...token, kind: 'manual_order_create', workspaceId, memberId };

describe('operation recovery wire contract', () => {
  it('allows exactly the opaque pair in encrypted storage', () => {
    expect(operationRecoveryTokenSchema.parse(token)).toEqual(token);
    for (const extra of [
      { kind: 'manual_order_create' },
      { workspaceId },
      { memberId },
      { payload: {} },
      { customerId: memberId },
      { legacyRequestHash: fingerprint },
      { amountMinor: 100 },
    ]) {
      expect(operationRecoveryTokenSchema.safeParse({ ...token, ...extra }).success).toBe(false);
    }
  });

  it.each([
    operationId.toUpperCase(),
    operationId.replace('-40a4-', '-50a4-'),
    operationId.replace('-8', '-7'),
    'not-an-id',
  ])('rejects noncanonical recovery ID %s', (id) => {
    expect(operationRecoveryTokenSchema.safeParse({ ...token, operationId: id }).success).toBe(
      false
    );
  });

  it.each(['a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'z'.repeat(64)])(
    'rejects noncanonical fingerprint %s',
    (value) => {
      expect(operationRecoveryTokenSchema.safeParse({ ...token, fingerprint: value }).success).toBe(
        false
      );
    }
  );

  it.each(OPERATION_RECOVERY_KINDS)('accepts the closed prepare operation %s', (kind) => {
    expect(operationRecoveryPrepareRequestSchema.parse({ ...reconcile, kind })).toEqual({
      ...reconcile,
      kind,
    });
  });

  it('requires the member precondition and rejects scope/body injection', () => {
    expect(operationRecoveryReconcileRequestSchema.parse(reconcile)).toEqual(reconcile);
    expect(operationRecoveryReconcileRequestSchema.safeParse(token).success).toBe(false);
    expect(
      operationRecoveryReconcileRequestSchema.safeParse({
        ...reconcile,
        kind: 'manual_order_create',
      }).success
    ).toBe(false);
    expect(
      operationRecoveryPrepareRequestSchema.safeParse({ ...reconcile, kind: 'send_message' })
        .success
    ).toBe(false);
    expect(
      operationRecoveryPrepareRequestSchema.safeParse({
        ...reconcile,
        kind: 'manual_order_create',
        userId: memberId,
      }).success
    ).toBe(false);
  });

  it.each(['pending', 'committed', 'definitive_not_committed'] as const)(
    'requires scope for a known %s response',
    (status) => {
      expect(operationRecoveryResponseSchema.parse({ ...known, status })).toEqual({
        ...known,
        status,
      });
      expect(
        operationRecoveryResponseSchema.safeParse({ ...token, kind: known.kind, status }).success
      ).toBe(false);
      expect(
        operationRecoveryResponseSchema.safeParse({ ...known, status, orderId: memberId }).success
      ).toBe(false);
    }
  );

  it('unknown discloses no known scope or kind and cannot masquerade as terminal', () => {
    const response = { ...token, status: 'unknown' };
    expect(operationRecoveryResponseSchema.parse(response)).toEqual(response);
    expect(operationRecoveryResponseSchema.safeParse({ ...known, status: 'unknown' }).success).toBe(
      false
    );
    expect(
      operationRecoveryResponseSchema.safeParse({ ...token, status: 'not_found' }).success
    ).toBe(false);
    expect(operationRecoveryResponseSchema.safeParse({ ...known, status: 'expired' }).success).toBe(
      false
    );
  });

  it('distinguishes terminal shape without granting authority', () => {
    expect(isTerminalOperationRecoveryStatus('committed')).toBe(true);
    expect(isTerminalOperationRecoveryStatus('definitive_not_committed')).toBe(true);
    expect(isTerminalOperationRecoveryStatus('pending')).toBe(false);
    expect(isTerminalOperationRecoveryStatus('unknown')).toBe(false);
  });

  it('uses a stable versioned fingerprint preimage and separates operation kind and ID', async () => {
    const preimage = operationRecoveryFingerprintPreimage(
      'manual_order_create',
      operationId,
      fingerprint
    );
    expect(preimage).toBe(
      '["sellerset-operation-recovery-v1","manual_order_create","e0c07419-4c56-40a4-8b3e-06b9dd7a32b1","aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]'
    );
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(preimage)
    );
    const hex = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    expect(hex).toBe('139ee6994b2ff2c8193dbce845f9849fe0c07d9f3dcd0d02e6d1911ec33a2309');
    expect(
      operationRecoveryFingerprintPreimage('product_create', operationId, fingerprint)
    ).not.toBe(preimage);
    expect(
      operationRecoveryFingerprintPreimage(
        'manual_order_create',
        'f0c07419-4c56-40a4-8b3e-06b9dd7a32b1',
        fingerprint
      )
    ).not.toBe(preimage);
    expect(() =>
      operationRecoveryFingerprintPreimage('manual_order_create', operationId, 'raw payload')
    ).toThrow();
  });
});
