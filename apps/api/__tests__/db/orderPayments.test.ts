import { randomUUID } from 'node:crypto';

import {
  OrderDomainError,
  WorkspaceRole,
  WorkspaceStatus,
  derivePaymentStatus,
  permissionsForRole,
  summarizeLedger,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  users,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  LedgerRequestError,
  recordLedgerEntry,
  type RecordLedgerEntryRequest,
} from '../../src/modules/orderPayments';
import { orderTenant, createOrder, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const ADMIN = permissionsForRole(WorkspaceRole.ADMIN);

/** Runs a promise that must reject and returns what it rejected with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to be rejected');
}

describe('order payment and refund recording (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;
  let orderId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await orderTenant(db);
    // The stored role is the authority (the fixture member is an agent), so the acting members are admins.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(inArray(workspaceMembers.id, [tenant.memberId, other.memberId]));
    // 2 x 10,000 plus 5% tax: the total is 21,000 minor units.
    orderId = (await createOrder(db, tenant)).order.id;
  });

  /** A trusted-caller request for the tenant's order; admin permissions so refunds are allowed. */
  function request(
    input: RecordLedgerEntryInput,
    overrides: Partial<RecordLedgerEntryRequest> = {}
  ): RecordLedgerEntryRequest {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: ADMIN,
      orderId,
      idempotencyKey: 'key-' + randomUUID(),
      input,
      ...overrides,
    };
  }

  // Builds a payment entry input, defaulting to UPI.
  const pay = (amountMinor: number, extra: Partial<RecordLedgerEntryInput> = {}) =>
    ({ kind: 'payment', amountMinor, method: 'upi', ...extra }) as RecordLedgerEntryInput;
  // Builds a refund entry input, defaulting to UPI.
  const refund = (amountMinor: number, extra: Partial<RecordLedgerEntryInput> = {}) =>
    ({ kind: 'refund', amountMinor, method: 'upi', ...extra }) as RecordLedgerEntryInput;

  /** Reads the stored ledger rows and order status for an order. */
  async function snapshot(id = orderId) {
    const entries = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, id));
    const [order] = await db.select().from(orders).where(eq(orders.id, id));
    return { entries, order: order! };
  }

  /** Asserts the stored status equals the one derived from the stored rows, and net stays in range. */
  async function expectLedgerConsistent(id = orderId) {
    const { entries, order } = await snapshot(id);
    expect(order.paymentStatus).toBe(derivePaymentStatus(order.totalMinor, entries));
    const { netMinor } = summarizeLedger(entries);
    expect(netMinor).toBeGreaterThanOrEqual(0);
    expect(netMinor).toBeLessThanOrEqual(order.totalMinor);
  }

  it('records an advance as a partial payment with member attribution, method and reference', async () => {
    const result = await recordLedgerEntry(
      db,
      request(pay(5000, { method: 'upi', reference: 'UPI-REF-1' }), { permissions: AGENT })
    );
    expect(result.replayed).toBe(false);
    expect(result.entry).toMatchObject({
      orderId,
      kind: 'payment',
      amountMinor: 5000,
      method: 'upi',
      reference: 'UPI-REF-1',
      recordedByMemberId: tenant.memberId,
    });
    expect(result.ledger).toEqual({
      paymentStatus: 'partially_paid',
      totalMinor: 21_000,
      paidMinor: 5000,
      refundedMinor: 0,
      netMinor: 5000,
      remainingMinor: 16_000,
    });
    const { order } = await snapshot();
    expect(order.paymentStatus).toBe('partially_paid');
  });

  it('exposes no workspace, key, hash or customer-level balance', async () => {
    const result = await recordLedgerEntry(db, request(pay(1000)));
    expect(Object.keys(result.entry).sort()).toEqual(
      [
        'amountMinor',
        'id',
        'kind',
        'method',
        'orderId',
        'recordedAt',
        'recordedByMemberId',
        'reference',
      ].sort()
    );
    expect(Object.keys(result.ledger)).not.toEqual(expect.arrayContaining(['customerBalance']));
    expect(JSON.stringify(result)).not.toMatch(/requestHash|idempotencyKey|workspaceId|link/i);
  });

  it('marks the order paid on the final payment and records COD and cash', async () => {
    await recordLedgerEntry(db, request(pay(1000, { method: 'cash' })));
    const result = await recordLedgerEntry(db, request(pay(20_000, { method: 'cod' })));
    expect(result.ledger.paymentStatus).toBe('paid');
    expect(result.ledger.remainingMinor).toBe(0);
    const { entries } = await snapshot();
    expect(entries.map((entry) => entry.method).sort()).toEqual(['cash', 'cod']);
    await expectLedgerConsistent();
  });

  it('rejects an overpayment and leaves the ledger and status untouched', async () => {
    await recordLedgerEntry(db, request(pay(20_000)));
    const error = await rejection(recordLedgerEntry(db, request(pay(1001))));
    expect(error).toBeInstanceOf(OrderDomainError);
    expect((error as OrderDomainError).code).toBe('OVERPAYMENT');
    const { entries, order } = await snapshot();
    expect(entries).toHaveLength(1);
    expect(order.paymentStatus).toBe('partially_paid');
  });

  it('rejects a refund above the net paid, including on an unpaid order', async () => {
    const unpaid = await rejection(recordLedgerEntry(db, request(refund(1))));
    expect((unpaid as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
    await recordLedgerEntry(db, request(pay(5000)));
    const tooMuch = await rejection(recordLedgerEntry(db, request(refund(5001))));
    expect((tooMuch as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
    expect((await snapshot()).entries).toHaveLength(1);
  });

  it('derives partially_paid then refunded from the ledger as refunds are recorded', async () => {
    await recordLedgerEntry(db, request(pay(21_000)));
    const partial = await recordLedgerEntry(db, request(refund(6000)));
    expect(partial.ledger).toMatchObject({
      paymentStatus: 'partially_paid',
      netMinor: 15_000,
      refundedMinor: 6000,
    });
    const full = await recordLedgerEntry(db, request(refund(15_000)));
    expect(full.ledger).toMatchObject({
      paymentStatus: 'refunded',
      netMinor: 0,
      remainingMinor: 21_000,
    });
    await expectLedgerConsistent();
  });

  it('refuses a refund from a member without the refund permission, writing nothing', async () => {
    await recordLedgerEntry(db, request(pay(5000)));
    const error = await rejection(
      recordLedgerEntry(db, request(refund(1000), { permissions: AGENT }))
    );
    expect(error).toMatchObject({ kind: 'forbidden' });
    expect((await snapshot()).entries).toHaveLength(1);
  });

  describe('zero-total order', () => {
    let zeroOrderId: string;
    beforeEach(async () => {
      const created = await createOrder(db, tenant, [{ quantity: 1, discountMinor: 10_000 }]);
      expect(created.order.totalMinor).toBe(0);
      zeroOrderId = created.order.id;
    });

    it('stays paid and accepts no payment or refund', async () => {
      const payment = await rejection(
        recordLedgerEntry(db, request(pay(1), { orderId: zeroOrderId }))
      );
      expect((payment as OrderDomainError).code).toBe('OVERPAYMENT');
      const refunded = await rejection(
        recordLedgerEntry(db, request(refund(1), { orderId: zeroOrderId }))
      );
      expect((refunded as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
      const { entries, order } = await snapshot(zeroOrderId);
      expect(entries).toHaveLength(0);
      expect(order.paymentStatus).toBe('paid');
    });
  });

  describe.each([
    ['cancelled', { status: 'cancelled' as const }],
    [
      'returned',
      {
        status: 'returned' as const,
        fulfilmentStatus: 'delivered' as const,
        returnStatus: 'received' as const,
      },
    ],
  ])('%s order (terminal)', (status, change) => {
    let preClose: RecordLedgerEntryRequest;
    beforeEach(async () => {
      preClose = request(pay(8000), { idempotencyKey: 'pre-close' });
      await recordLedgerEntry(db, preClose);
      await db.update(orders).set(change).where(eq(orders.id, orderId));
    });

    it('accepts a refund of money already received without changing the order status', async () => {
      const result = await recordLedgerEntry(db, request(refund(8000)));
      expect(result.ledger.paymentStatus).toBe('refunded');
      expect((await snapshot()).order.status).toBe(status);
      await expectLedgerConsistent();
    });

    it('still refuses a refund above the net paid', async () => {
      const error = await rejection(recordLedgerEntry(db, request(refund(8001))));
      expect((error as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
    });

    it('refuses a new payment and writes no ledger entry', async () => {
      const before = await snapshot();
      const error = await rejection(recordLedgerEntry(db, request(pay(1000))));
      expect(error).toMatchObject({ kind: 'order_terminal' });
      const after = await snapshot();
      expect(after.entries).toHaveLength(1);
      expect(after.order.paymentStatus).toBe(before.order.paymentStatus);
      expect(after.order.updatedAt).toEqual(before.order.updatedAt);
    });

    it('still replays the payment recorded before the order closed, writing nothing', async () => {
      const replay = await recordLedgerEntry(db, preClose);
      expect(replay.replayed).toBe(true);
      expect(replay.entry.amountMinor).toBe(8000);
      expect((await snapshot()).entries).toHaveLength(1);
    });
  });

  describe('tenancy and actor', () => {
    it('answers a cross-tenant order exactly like a missing one and has no side effects', async () => {
      const foreign = await rejection(
        recordLedgerEntry(
          db,
          request(pay(1000), {
            userId: other.userId,
            workspaceId: other.workspaceId,
            memberId: other.memberId,
            idempotencyKey: 'shared-key',
          })
        )
      );
      const missing = await rejection(
        recordLedgerEntry(
          db,
          request(pay(1000), { orderId: randomUUID(), idempotencyKey: 'shared-key' })
        )
      );
      const malformed = await rejection(
        recordLedgerEntry(db, request(pay(1000), { orderId: 'not-a-uuid' }))
      );
      for (const error of [foreign, missing, malformed]) {
        expect(error).toBeInstanceOf(LedgerRequestError);
        expect(error).toMatchObject({ kind: 'not_found', fields: undefined, message: 'not_found' });
      }
      const { entries, order } = await snapshot();
      expect(entries).toHaveLength(0);
      expect(order.paymentStatus).toBe('unpaid');
      // The refused key was not burned: the owning tenant can still use it.
      const ok = await recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'shared-key' }));
      expect(ok.replayed).toBe(false);
    });

    it('scopes idempotency keys to the workspace', async () => {
      const otherOrderId = (await createOrder(db, other)).order.id;
      await recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'same' }));
      const result = await recordLedgerEntry(
        db,
        request(pay(1000), {
          userId: other.userId,
          workspaceId: other.workspaceId,
          memberId: other.memberId,
          orderId: otherOrderId,
          idempotencyKey: 'same',
        })
      );
      expect(result.replayed).toBe(false);
      expect((await snapshot(otherOrderId)).entries).toHaveLength(1);
    });

    it('refuses a member of another workspace, a removed member and an unknown member', async () => {
      for (const memberId of [other.memberId, randomUUID()]) {
        const error = await rejection(recordLedgerEntry(db, request(pay(1000), { memberId })));
        expect(error).toMatchObject({ kind: 'forbidden' });
      }
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(workspaceMembers.id, tenant.memberId),
            eq(workspaceMembers.workspaceId, tenant.workspaceId)
          )
        );
      const removed = await rejection(recordLedgerEntry(db, request(pay(1000))));
      expect(removed).toMatchObject({ kind: 'forbidden' });
      expect((await snapshot()).entries).toHaveLength(0);
    });
  });

  describe('current actor authorization', () => {
    /** Changes the stored member row, as a role change or removal landing after the request was authorised would. */
    function changeMember(memberId: string, change: Partial<typeof workspaceMembers.$inferInsert>) {
      return db.update(workspaceMembers).set(change).where(eq(workspaceMembers.id, memberId));
    }

    /** Adds a second member to the tenant's workspace with the given stored role. */
    async function addMember(role: WorkspaceRole) {
      const token = randomUUID().replaceAll('-', '').slice(0, 16);
      const [user] = await db
        .insert(users)
        .values({ email: token + '@example.test', name: 'Teammate', username: 'mate_' + token })
        .returning();
      const [member] = await db
        .insert(workspaceMembers)
        .values({
          workspaceId: tenant.workspaceId,
          userId: user!.id,
          role,
          displayName: 'Teammate',
        })
        .returning();
      return { memberId: member!.id, userId: user!.id };
    }

    /** Asserts a refused actor left the ledger exactly as it was. */
    async function expectEntries(count: number) {
      expect((await snapshot()).entries).toHaveLength(count);
      await expectLedgerConsistent();
    }

    it('refuses a refund once the stored role is downgraded, though the request still carries the old permissions', async () => {
      await recordLedgerEntry(db, request(pay(5000)));
      for (const stale of [WorkspaceRole.AGENT, WorkspaceRole.MODERATOR]) {
        await changeMember(tenant.memberId, { role: stale });
        const error = await rejection(
          recordLedgerEntry(db, request(refund(1000), { permissions: ADMIN }))
        );
        expect(error).toMatchObject({ kind: 'forbidden' });
      }
      await expectEntries(1);
    });

    it('keeps a downgraded member to payments, which the agent role still holds, and still honours a narrower request', async () => {
      await changeMember(tenant.memberId, { role: WorkspaceRole.AGENT });
      const paid = await recordLedgerEntry(db, request(pay(1000), { permissions: ADMIN }));
      expect(paid.replayed).toBe(false);
      await changeMember(tenant.memberId, { role: WorkspaceRole.OWNER });
      await expect(
        recordLedgerEntry(db, request(refund(500), { permissions: AGENT }))
      ).rejects.toMatchObject({ kind: 'forbidden' });
      const refunded = await recordLedgerEntry(db, request(refund(500), { permissions: ADMIN }));
      expect(refunded.entry.recordedByMemberId).toBe(tenant.memberId);
      await expectEntries(2);
    });

    it('fails a replay closed once the member is removed or downgraded, returning nothing', async () => {
      const payment = await recordLedgerEntry(
        db,
        request(pay(5000), { idempotencyKey: 'pay-replay' })
      );
      await recordLedgerEntry(db, request(refund(1000), { idempotencyKey: 'refund-replay' }));
      await changeMember(tenant.memberId, { role: WorkspaceRole.AGENT });
      await expect(
        recordLedgerEntry(db, request(refund(1000), { idempotencyKey: 'refund-replay' }))
      ).rejects.toMatchObject({ kind: 'forbidden' });
      // An agent may still replay the payment, and gets the original entry.
      const replay = await recordLedgerEntry(
        db,
        request(pay(5000), { idempotencyKey: 'pay-replay' })
      );
      expect(replay).toMatchObject({ replayed: true, entry: { id: payment.entry.id } });
      await changeMember(tenant.memberId, { removedAt: new Date() });
      await expect(
        recordLedgerEntry(db, request(pay(5000), { idempotencyKey: 'pay-replay' }))
      ).rejects.toMatchObject({ kind: 'forbidden' });
      await expectEntries(2);
    });

    it('answers a removed or downgraded member with forbidden before looking at the order, and burns no key', async () => {
      const foreignOrderId = (await createOrder(db, other)).order.id;
      await changeMember(tenant.memberId, { role: WorkspaceRole.AGENT });
      for (const target of [{ orderId: randomUUID() }, { orderId: foreignOrderId }]) {
        await expect(
          recordLedgerEntry(db, request(refund(100), { ...target, idempotencyKey: 'early-key' }))
        ).rejects.toMatchObject({ kind: 'forbidden' });
      }
      await changeMember(tenant.memberId, { role: WorkspaceRole.ADMIN });
      const ok = await recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'early-key' }));
      expect(ok.replayed).toBe(false);
    });

    it('refuses payments, refunds and replays while the workspace is deleting, and recovers if it is active again', async () => {
      await recordLedgerEntry(db, request(pay(5000), { idempotencyKey: 'before-status' }));
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      for (const input of [pay(1000), refund(1000)]) {
        await expect(recordLedgerEntry(db, request(input))).rejects.toMatchObject({
          kind: 'forbidden',
        });
      }
      await expect(
        recordLedgerEntry(db, request(pay(5000), { idempotencyKey: 'before-status' }))
      ).rejects.toMatchObject({ kind: 'forbidden' });
      await expectEntries(1);
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.ACTIVE })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await recordLedgerEntry(db, request(pay(1000)))).replayed).toBe(false);
    });

    it('binds the actor to the workspace: another tenant’s member, or a member id with another workspace id, is refused', async () => {
      const foreignOrderId = (await createOrder(db, other)).order.id;
      const pairings: [Partial<RecordLedgerEntryRequest>, 'forbidden' | 'not_found'][] = [
        // The other tenant's member id under this workspace.
        [{ memberId: other.memberId }, 'forbidden'],
        // This tenant's member id under the other workspace.
        [{ workspaceId: other.workspaceId, orderId: foreignOrderId }, 'forbidden'],
        // A valid member of the other workspace asking for this tenant's order.
        [
          { userId: other.userId, workspaceId: other.workspaceId, memberId: other.memberId },
          'not_found',
        ],
      ];
      for (const [pairing, kind] of pairings) {
        const error = await rejection(recordLedgerEntry(db, request(pay(1000), pairing)));
        expect(error).toMatchObject({ kind });
      }
      await expectEntries(0);
      expect((await snapshot(foreignOrderId)).entries).toHaveLength(0);
    });

    it('refuses a same-workspace member belonging to another account before any write or replay', async () => {
      const teammate = await addMember(WorkspaceRole.ADMIN);
      const base = request(pay(1000), { idempotencyKey: 'same-actor' });
      // A middleware mistake claiming a different account's member cannot confer its authority.
      await expect(
        recordLedgerEntry(db, { ...base, userId: teammate.userId })
      ).rejects.toMatchObject({
        kind: 'forbidden',
      });
      await expectEntries(0);
      const created = await recordLedgerEntry(db, base);
      await expect(
        recordLedgerEntry(db, { ...base, userId: teammate.userId })
      ).rejects.toMatchObject({
        kind: 'forbidden',
      });
      await expect(recordLedgerEntry(db, { ...base, userId: 'not-a-uuid' })).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect((await recordLedgerEntry(db, base)).entry.id).toBe(created.entry.id);
      await expectEntries(1);
    });

    it('records the acting member, not another one, and judges each member by their own stored role', async () => {
      const moderator = await addMember(WorkspaceRole.MODERATOR);
      const admin = await addMember(WorkspaceRole.ADMIN);
      const paid = await recordLedgerEntry(
        db,
        request(pay(5000), {
          ...moderator,
          permissions: permissionsForRole(WorkspaceRole.MODERATOR),
        })
      );
      expect(paid.entry.recordedByMemberId).toBe(moderator.memberId);
      await expect(
        recordLedgerEntry(db, request(refund(1000), { ...moderator, permissions: ADMIN }))
      ).rejects.toMatchObject({ kind: 'forbidden' });
      const refunded = await recordLedgerEntry(db, request(refund(1000), admin));
      expect(refunded.entry.recordedByMemberId).toBe(admin.memberId);
      await expectEntries(2);
    });

    describe('concurrent revocation', () => {
      it('waits for an in-flight removal and then refuses, writing nothing', async () => {
        const removal = holdTransaction(db, async (tx) => {
          await tx
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, tenant.memberId));
        });
        try {
          await removal.ready;
          const pending = rejection(recordLedgerEntry(db, request(pay(1000))));
          await waitForBlockedSessions(db, 1);
          removal.release();
          await removal.finished;
          expect(await pending).toMatchObject({ kind: 'forbidden' });
        } finally {
          removal.release();
          await removal.finished.catch(() => undefined);
        }
        await expectEntries(0);
      });

      it('waits for an in-flight role downgrade and then refuses a refund', async () => {
        await recordLedgerEntry(db, request(pay(5000)));
        const downgrade = holdTransaction(db, async (tx) => {
          await tx
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.AGENT })
            .where(eq(workspaceMembers.id, tenant.memberId));
        });
        try {
          await downgrade.ready;
          const pending = rejection(recordLedgerEntry(db, request(refund(1000))));
          await waitForBlockedSessions(db, 1);
          downgrade.release();
          await downgrade.finished;
          expect(await pending).toMatchObject({ kind: 'forbidden' });
        } finally {
          downgrade.release();
          await downgrade.finished.catch(() => undefined);
        }
        await expectEntries(1);
      });

      it('waits for an in-flight workspace deactivation and then refuses a replay', async () => {
        const base = request(pay(1000), { idempotencyKey: 'workspace-revoked' });
        await recordLedgerEntry(db, base);
        const deactivation = holdTransaction(db, async (tx) => {
          await tx
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, tenant.workspaceId));
        });
        try {
          await deactivation.ready;
          const pending = rejection(recordLedgerEntry(db, base));
          await waitForBlockedSessions(db, 1);
          deactivation.release();
          await deactivation.finished;
          expect(await pending).toMatchObject({ kind: 'forbidden' });
        } finally {
          deactivation.release();
          await deactivation.finished.catch(() => undefined);
        }
        await expectEntries(1);
      });

      it('holds a concurrent removal back until the recording commits, then fails the replay closed', async () => {
        // Another transaction holds the order row, so the recording has passed its actor check and is waiting on the order.
        const holder = holdTransaction(db, async (tx) => {
          await tx
            .select({ id: orders.id })
            .from(orders)
            .where(eq(orders.id, orderId))
            .for('update');
        });
        let removalDone = false;
        let recording: ReturnType<typeof recordLedgerEntry> | undefined;
        let removing: Promise<void> | undefined;
        try {
          await holder.ready;
          recording = recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'raced' }));
          await waitForBlockedSessions(db, 1);
          removing = changeMember(tenant.memberId, { removedAt: new Date() }).then(() => {
            removalDone = true;
          });
          await waitForBlockedSessions(db, 2);
          expect(removalDone).toBe(false);
        } finally {
          holder.release();
          await holder.finished.catch(() => undefined);
        }
        expect((await recording!).replayed).toBe(false);
        await removing!;
        await expectEntries(1);
        await expect(
          recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'raced' }))
        ).rejects.toMatchObject({ kind: 'forbidden' });
        await expectEntries(1);
      });
    });
  });

  describe('idempotency', () => {
    it('returns the original entry for a replay and writes nothing', async () => {
      const first = request(pay(5000, { reference: 'R1' }), { idempotencyKey: 'replay-key' });
      const created = await recordLedgerEntry(db, first);
      const { order: before } = await snapshot();
      const replay = await recordLedgerEntry(db, first);
      expect(replay.replayed).toBe(true);
      expect(replay.entry).toEqual(created.entry);
      const { entries, order } = await snapshot();
      expect(entries).toHaveLength(1);
      expect(order.updatedAt).toEqual(before.updatedAt);
    });

    it('still returns the original entry after later entries and a normalized-case replay', async () => {
      const first = request(pay(5000), { idempotencyKey: 'late-replay' });
      const created = await recordLedgerEntry(db, first);
      await recordLedgerEntry(db, request(pay(2000)));
      const replay = await recordLedgerEntry(db, {
        ...first,
        workspaceId: first.workspaceId.toUpperCase(),
        memberId: first.memberId.toUpperCase(),
        userId: first.userId.toUpperCase(),
        orderId: first.orderId.toUpperCase(),
      });
      expect(replay.replayed).toBe(true);
      expect(replay.entry.id).toBe(created.entry.id);
      expect(replay.ledger.netMinor).toBe(7000);
      expect((await snapshot()).entries).toHaveLength(2);
    });

    it('serialises concurrent retries that differ only in the casing of the workspace, member and order ids', async () => {
      const base = request(pay(5000), { idempotencyKey: 'case-key' });
      const variants = [
        base,
        { ...base, workspaceId: base.workspaceId.toUpperCase() },
        { ...base, memberId: base.memberId.toUpperCase(), orderId: base.orderId.toUpperCase() },
        {
          ...base,
          workspaceId: base.workspaceId.toUpperCase(),
          memberId: base.memberId.toUpperCase(),
          orderId: base.orderId.toUpperCase(),
        },
      ];
      const results = await Promise.all(
        Array.from({ length: 12 }, (_unused, index) =>
          recordLedgerEntry(db, variants[index % variants.length]!)
        )
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.entry.id)).size).toBe(1);
      expect((await snapshot()).entries).toHaveLength(1);
    });

    it('refuses a key raced across two orders with a conflict, not a database error, whatever the workspace casing', async () => {
      const secondOrderId = (await createOrder(db, tenant)).order.id;
      const rounds = 8;
      let recorded = 0;
      for (let round = 0; round < rounds; round += 1) {
        const base = request(pay(100), { idempotencyKey: `two-orders-${round}` });
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, (_unused, index) =>
            recordLedgerEntry(db, {
              ...base,
              orderId: index % 2 === 0 ? orderId : secondOrderId,
              workspaceId: index % 4 < 2 ? base.workspaceId : base.workspaceId.toUpperCase(),
            })
          )
        );
        for (const result of results) {
          if (result.status === 'rejected') {
            expect(result.reason).toMatchObject({ kind: 'idempotency_conflict' });
          }
        }
        recorded += results.filter(
          (result) => result.status === 'fulfilled' && !result.value.replayed
        ).length;
      }
      // Exactly one entry per key, whichever order won it.
      expect(recorded).toBe(rounds);
      const stored =
        (await snapshot()).entries.length + (await snapshot(secondOrderId)).entries.length;
      expect(stored).toBe(rounds);
    });

    it('replays a rejected-then-corrected key only as the corrected request', async () => {
      await rejection(recordLedgerEntry(db, request(pay(99_999), { idempotencyKey: 'retry' })));
      const ok = await recordLedgerEntry(db, request(pay(1000), { idempotencyKey: 'retry' }));
      expect(ok.replayed).toBe(false);
    });

    it('answers 409 for the same key with a different amount, method, reference, kind, order or member', async () => {
      const token = randomUUID().replaceAll('-', '').slice(0, 16);
      const [colleagueUser] = await db
        .insert(users)
        .values({ email: token + '@example.test', name: 'Colleague', username: 'peer_' + token })
        .returning();
      const [secondMember] = await db
        .insert(workspaceMembers)
        .values({
          workspaceId: tenant.workspaceId,
          userId: colleagueUser!.id,
          role: WorkspaceRole.ADMIN,
          displayName: 'Colleague',
        })
        .returning();
      // A second order for the same tenant.
      const secondOrderId = (await createOrder(db, tenant)).order.id;
      await recordLedgerEntry(db, request(pay(5000, { reference: 'A' }), { idempotencyKey: 'k' }));
      const variants: Partial<RecordLedgerEntryRequest>[] = [
        { input: pay(5001, { reference: 'A' }) },
        { input: pay(5000, { reference: 'A', method: 'cash' }) },
        { input: pay(5000, { reference: 'B' }) },
        { input: pay(5000) },
        { input: refund(5000, { reference: 'A' }) },
        { orderId: secondOrderId },
        { memberId: secondMember!.id, userId: colleagueUser!.id },
      ];
      for (const override of variants) {
        const error = await rejection(
          recordLedgerEntry(
            db,
            request(pay(5000, { reference: 'A' }), { idempotencyKey: 'k', ...override })
          )
        );
        expect(error).toMatchObject({ kind: 'idempotency_conflict' });
      }
      expect((await snapshot()).entries).toHaveLength(1);
      expect((await snapshot(secondOrderId)).entries).toHaveLength(0);
    });
  });

  describe('concurrency', () => {
    it('lets only the payments that fit succeed when many race for one order', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => recordLedgerEntry(db, request(pay(5000))))
      );
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      expect(fulfilled).toHaveLength(4);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as OrderDomainError).code).toBe('OVERPAYMENT');
        }
      }
      const { entries, order } = await snapshot();
      expect(entries).toHaveLength(4);
      expect(order.paymentStatus).toBe('partially_paid');
      await expectLedgerConsistent();
    });

    it('records one entry when the same key is sent concurrently', async () => {
      const same = request(pay(5000), { idempotencyKey: 'dup-key' });
      const results = await Promise.all(
        Array.from({ length: 8 }, () => recordLedgerEntry(db, same))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.entry.id)).size).toBe(1);
      expect((await snapshot()).entries).toHaveLength(1);
    });

    it('lets one of several different requests win a shared key and refuses the rest', async () => {
      const results = await Promise.allSettled(
        [1000, 2000, 3000, 4000, 5000, 6000].map((amount) =>
          recordLedgerEntry(db, request(pay(amount), { idempotencyKey: 'contested' }))
        )
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({ kind: 'idempotency_conflict' });
        }
      }
      expect((await snapshot()).entries).toHaveLength(1);
    });

    it('lets only one of two competing refunds succeed', async () => {
      await recordLedgerEntry(db, request(pay(20_000)));
      const results = await Promise.allSettled([
        recordLedgerEntry(db, request(refund(15_000))),
        recordLedgerEntry(db, request(refund(15_000))),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find(
        (result) => result.status === 'rejected'
      ) as PromiseRejectedResult;
      expect((failed.reason as OrderDomainError).code).toBe('REFUND_EXCEEDS_PAID');
      expect(summarizeLedger((await snapshot()).entries).netMinor).toBe(5000);
    });

    it('keeps the ledger consistent under a mixed storm of payments and refunds', async () => {
      await recordLedgerEntry(db, request(pay(10_000)));
      const operations = [
        pay(12_000),
        refund(10_000),
        pay(7000),
        refund(4000),
        pay(9000),
        refund(9000),
        pay(3000),
        refund(2000),
        pay(11_000),
        refund(6000),
      ];
      const results = await Promise.allSettled(
        operations.map((input) => recordLedgerEntry(db, request(input)))
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(['OVERPAYMENT', 'REFUND_EXCEEDS_PAID']).toContain(
            (result.reason as OrderDomainError).code
          );
        }
      }
      const { entries } = await snapshot();
      expect(entries).toHaveLength(
        1 + results.filter((result) => result.status === 'fulfilled').length
      );
      await expectLedgerConsistent();
    });
  });

  describe('rollback', () => {
    afterEach(async () => {
      await db.execute(sql`drop function if exists test_fail_status_update() cascade`);
    });

    it('writes no entry and no status change when the transaction fails after the insert', async () => {
      await db.execute(sql`
        create function test_fail_status_update() returns trigger language plpgsql as $$
        begin raise exception 'injected failure'; end $$`);
      await db.execute(sql`
        create trigger test_fail_status_update before update of payment_status on orders
        for each row execute function test_fail_status_update()`);
      await rejection(recordLedgerEntry(db, request(pay(5000), { idempotencyKey: 'rolled-back' })));
      const { entries, order } = await snapshot();
      expect(entries).toHaveLength(0);
      expect(order.paymentStatus).toBe('unpaid');

      await db.execute(sql`drop function test_fail_status_update() cascade`);
      const retry = await recordLedgerEntry(
        db,
        request(pay(5000), { idempotencyKey: 'rolled-back' })
      );
      expect(retry.replayed).toBe(false);
      expect((await snapshot()).entries).toHaveLength(1);
    });
  });
});
