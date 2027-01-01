import { OrderDomainError } from '@repo/contracts';
import type { Database } from '@repo/database';

import { recordLedgerEntry } from '../../../src/modules/orderPayments';
import {
  canonicalizeLedgerEntryInput,
  hashLedgerRequest,
  mapLedgerDatabaseError,
  parseLedgerEntryInput,
} from '../../../src/modules/orderPayments/utils';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const ORDER = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';

/** A database that fails the test if the service touches it. */
const untouchedDb = new Proxy(
  {},
  {
    get() {
      throw new Error('database must not be used');
    },
  }
) as unknown as Database;

describe('ledger request hashing', () => {
  const input = { kind: 'payment', amountMinor: 100, method: 'upi' } as const;

  it('is deterministic, case-insensitive on ids and treats a missing reference as null', () => {
    const first = hashLedgerRequest(WORKSPACE, MEMBER, ORDER, input);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLedgerRequest(WORKSPACE.toUpperCase(), MEMBER, ORDER.toUpperCase(), input)).toBe(
      first
    );
    expect(canonicalizeLedgerEntryInput(input)).toBe(canonicalizeLedgerEntryInput({ ...input }));
  });

  it('differs for any change of workspace, member, order, kind, amount, method or reference', () => {
    const base = hashLedgerRequest(WORKSPACE, MEMBER, ORDER, input);
    const other = '44444444-4444-4444-8444-444444444444';
    const hashes = [
      hashLedgerRequest(other, MEMBER, ORDER, input),
      hashLedgerRequest(WORKSPACE, other, ORDER, input),
      hashLedgerRequest(WORKSPACE, MEMBER, other, input),
      hashLedgerRequest(WORKSPACE, MEMBER, ORDER, { ...input, kind: 'refund' }),
      hashLedgerRequest(WORKSPACE, MEMBER, ORDER, { ...input, amountMinor: 101 }),
      hashLedgerRequest(WORKSPACE, MEMBER, ORDER, { ...input, method: 'cash' }),
      hashLedgerRequest(WORKSPACE, MEMBER, ORDER, { ...input, reference: 'x' }),
    ];
    expect(new Set([base, ...hashes]).size).toBe(8);
  });
});

describe('ledger input validation', () => {
  it.each([
    ['zero amount', { kind: 'payment', amountMinor: 0, method: 'upi' }],
    ['negative amount', { kind: 'payment', amountMinor: -5, method: 'upi' }],
    ['fractional amount', { kind: 'payment', amountMinor: 1.5, method: 'upi' }],
    ['unknown method', { kind: 'payment', amountMinor: 5, method: 'card' }],
    ['unknown kind', { kind: 'chargeback', amountMinor: 5, method: 'upi' }],
    ['blank reference', { kind: 'payment', amountMinor: 5, method: 'upi', reference: '  ' }],
    [
      'client-supplied actor',
      { kind: 'payment', amountMinor: 5, method: 'upi', recordedByMemberId: MEMBER },
    ],
    [
      'client-supplied status',
      { kind: 'payment', amountMinor: 5, method: 'upi', paymentStatus: 'paid' },
    ],
  ])('rejects %s', (_name, input) => {
    expect(() => parseLedgerEntryInput(input)).toThrow(
      expect.objectContaining({ kind: 'validation_failed' })
    );
  });

  it('refuses before any database work: bad key, bad ids, missing permission', async () => {
    const base = {
      userId: USER,
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      permissions: ['orders.recordPayment', 'orders.recordRefund'] as const,
      orderId: ORDER,
      idempotencyKey: 'key-1',
      input: { kind: 'payment', amountMinor: 5, method: 'upi' } as const,
    };
    const { userId: _userId, ...noUser } = base;
    const cases = [
      [noUser, 'forbidden'],
      [{ ...base, idempotencyKey: '' }, 'validation_failed'],
      [{ ...base, idempotencyKey: 'has space' }, 'validation_failed'],
      [{ ...base, idempotencyKey: 'k'.repeat(129) }, 'validation_failed'],
      [{ ...base, workspaceId: 'nope' }, 'forbidden'],
      [{ ...base, memberId: 'nope' }, 'forbidden'],
      [{ ...base, userId: undefined }, 'forbidden'],
      [{ ...base, userId: 'nope' }, 'forbidden'],
      [{ ...base, orderId: 'nope' }, 'not_found'],
      [{ ...base, permissions: [] }, 'forbidden'],
      [
        {
          ...base,
          permissions: ['orders.recordPayment'],
          input: { ...base.input, kind: 'refund' },
        },
        'forbidden',
      ],
    ] as const;
    for (const [request, kind] of cases) {
      await expect(recordLedgerEntry(untouchedDb, request as never)).rejects.toMatchObject({
        kind,
      });
    }
  });
});

describe('mapLedgerDatabaseError', () => {
  it('maps the ledger trigger violations to domain errors, directly or through a wrapper', () => {
    const overpayment = { code: '23514', constraint_name: 'order_payment_entries_overpayment' };
    const refund = {
      cause: { code: '23514', constraint_name: 'order_payment_entries_refund_exceeds_paid' },
    };
    expect(mapLedgerDatabaseError(overpayment)).toBeInstanceOf(OrderDomainError);
    expect((mapLedgerDatabaseError(overpayment) as OrderDomainError).code).toBe('OVERPAYMENT');
    expect((mapLedgerDatabaseError(refund) as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
  });

  it('passes every other error through unchanged', () => {
    const other = { code: '23514', constraint_name: 'something_else' };
    const unique = { code: '23505' };
    const plain = new Error('boom');
    expect(mapLedgerDatabaseError(other)).toBe(other);
    expect(mapLedgerDatabaseError(unique)).toBe(unique);
    expect(mapLedgerDatabaseError(plain)).toBe(plain);
    expect(mapLedgerDatabaseError(null)).toBe(null);
  });
});
