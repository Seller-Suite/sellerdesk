import {
  assertLedgerEntryAllowed,
  derivePaymentStatus,
  OrderDomainError,
  paymentHistoryQuerySchema,
  paymentHistoryResponseSchema,
  recordLedgerEntryInputSchema,
  remainingMinor,
  summarizeLedger,
  type LedgerAmount,
} from '../../src';

/** A payment ledger entry of the given amount. */
const pay = (amountMinor: number): LedgerAmount => ({ kind: 'payment', amountMinor });
/** A refund ledger entry of the given amount. */
const refund = (amountMinor: number): LedgerAmount => ({ kind: 'refund', amountMinor });

/** Captures the domain error code thrown by a call. */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof OrderDomainError ? error.code : 'NOT_DOMAIN_ERROR';
  }
  return undefined;
}

describe('recordLedgerEntryInputSchema', () => {
  const valid = { kind: 'payment', amountMinor: 500, method: 'upi', reference: 'UTR123' };

  it('accepts a manual payment and an entry without a reference', () => {
    expect(recordLedgerEntryInputSchema.safeParse(valid).success).toBe(true);
    expect(
      recordLedgerEntryInputSchema.safeParse({ kind: 'refund', amountMinor: 1, method: 'cod' })
        .success
    ).toBe(true);
  });

  it.each([
    ['zero amount', { ...valid, amountMinor: 0 }],
    ['negative amount', { ...valid, amountMinor: -1 }],
    ['fractional amount', { ...valid, amountMinor: 1.5 }],
    ['unknown method such as a gateway', { ...valid, method: 'razorpay' }],
    ['blank reference', { ...valid, reference: '   ' }],
    ['server-owned actor', { ...valid, recordedByMemberId: 'x' }],
    ['server-owned time', { ...valid, recordedAt: '2026-12-28T00:00:00Z' }],
  ])('rejects %s', (_label, input) => {
    expect(recordLedgerEntryInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('ledger summary and payment status', () => {
  it('sums payments and refunds', () => {
    expect(summarizeLedger([pay(300), pay(200), refund(100)])).toEqual({
      paidMinor: 500,
      refundedMinor: 100,
      netMinor: 400,
    });
    expect(summarizeLedger([])).toEqual({ paidMinor: 0, refundedMinor: 0, netMinor: 0 });
  });

  it('derives the status from the ledger only', () => {
    expect(derivePaymentStatus(1000, [])).toBe('unpaid');
    expect(derivePaymentStatus(1000, [pay(400)])).toBe('partially_paid');
    expect(derivePaymentStatus(1000, [pay(400), pay(600)])).toBe('paid');
    expect(derivePaymentStatus(1000, [pay(1000), refund(200)])).toBe('partially_paid');
    expect(derivePaymentStatus(1000, [pay(1000), refund(1000)])).toBe('refunded');
    expect(derivePaymentStatus(0, [])).toBe('paid');
  });

  it('computes the remaining amount on the order, never below zero', () => {
    expect(remainingMinor(1000, [pay(400)])).toBe(600);
    expect(remainingMinor(1000, [pay(1000), refund(300)])).toBe(300);
    expect(remainingMinor(1000, [pay(1200)])).toBe(0);
  });
});

describe('assertLedgerEntryAllowed', () => {
  it('allows a payment up to the remaining amount and a refund up to the net paid', () => {
    expect(() => assertLedgerEntryAllowed(1000, [pay(400)], pay(600))).not.toThrow();
    expect(() => assertLedgerEntryAllowed(1000, [pay(400)], refund(400))).not.toThrow();
    expect(() => assertLedgerEntryAllowed(1000, [pay(1000), refund(500)], pay(500))).not.toThrow();
  });

  it('rejects overpayment instead of accepting it silently', () => {
    expect(codeOf(() => assertLedgerEntryAllowed(1000, [pay(400)], pay(601)))).toBe('OVERPAYMENT');
  });

  it('rejects a refund above what is net paid', () => {
    expect(codeOf(() => assertLedgerEntryAllowed(1000, [pay(400)], refund(401)))).toBe(
      'REFUND_EXCEEDS_PAID'
    );
    expect(codeOf(() => assertLedgerEntryAllowed(1000, [pay(400), refund(100)], refund(301)))).toBe(
      'REFUND_EXCEEDS_PAID'
    );
  });
});

describe('payment history contract', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const item = {
    id,
    kind: 'payment',
    amountMinor: 1,
    method: 'upi',
    recordedByMemberId: id,
    recordedAt: '2026-12-01T10:00:00.000Z',
  };

  it('defaults and bounds the page and canonicalizes a valid cursor', () => {
    expect(paymentHistoryQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(paymentHistoryQuerySchema.parse({ cursor: id.toUpperCase(), limit: '100' })).toEqual({
      cursor: id,
      limit: 100,
    });
    for (const query of [
      { limit: 101 },
      { limit: 0 },
      { limit: 1.5 },
      { cursor: 'bad' },
      { workspaceId: id },
    ]) {
      expect(paymentHistoryQuerySchema.safeParse(query).success).toBe(false);
    }
  });

  it('accepts only the explicit history fields and a valid cursor', () => {
    expect(paymentHistoryResponseSchema.parse({ items: [item], nextCursor: id })).toEqual({
      items: [item],
      nextCursor: id,
    });
    for (const extra of [
      { reference: 'sensitive' },
      { recordedByMemberId: 'bad' },
      { requestHash: 'internal' },
      { amountMinor: 0 },
    ]) {
      expect(
        paymentHistoryResponseSchema.safeParse({ items: [{ ...item, ...extra }], nextCursor: null })
          .success
      ).toBe(false);
    }
  });
});
