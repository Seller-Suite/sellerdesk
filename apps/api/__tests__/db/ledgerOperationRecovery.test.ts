import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  type OperationRecoveryKind,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orderPaymentEntries,
  orders,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { lockOperationKey } from '../../src/modules/operationRecovery/admission';
import {
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import { LEDGER_KEY_LOCK_PREFIX } from '../../src/modules/orderPayments/constants';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import type { RecordLedgerEntryRequest } from '../../src/modules/orderPayments/types';
import { hashLedgerRequest } from '../../src/modules/orderPayments/utils';
import { createOrder, orderTenant } from '../utils/orderFixtures';
import { addCatalogMember } from '../utils/productFixtures';
import { createRecoveryReadHarness } from '../utils/recoverySdkHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

function kindOf(input: RecordLedgerEntryInput): OperationRecoveryKind {
  return input.kind === 'payment' ? 'payment_record' : 'refund_record';
}
function canonicalHash(r: RecordLedgerEntryRequest) {
  return hashLedgerRequest(r.workspaceId, r.memberId, r.orderId, r.input);
}
function tokenFor(r: RecordLedgerEntryRequest) {
  return {
    operationId: r.idempotencyKey,
    fingerprint: createHash('sha256')
      .update(
        operationRecoveryFingerprintPreimage(kindOf(r.input), r.idempotencyKey, canonicalHash(r))
      )
      .digest('hex'),
  };
}

describe('canonical ledger writer with authoritative recovery in real PostgreSQL', () => {
  let test: TestDatabase;
  let db: Database;
  let actor: RecoveryActor;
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
    const tenant = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    actor = {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    orderId = (await createOrder(db, tenant)).order.id;
  });

  function request(
    kind: 'payment' | 'refund' = 'payment',
    amountMinor = 3000
  ): RecordLedgerEntryRequest {
    return {
      ...actor,
      orderId,
      idempotencyKey: randomUUID(),
      input: { kind, amountMinor, method: 'upi' },
    };
  }
  async function prepare(r: RecordLedgerEntryRequest) {
    const token = tokenFor(r);
    expect(await prepareOperation(db, actor, kindOf(r.input), token)).toMatchObject({
      status: 'pending',
    });
    return token;
  }
  async function status(r: RecordLedgerEntryRequest) {
    return (await readOperationStatus(db, actor, tokenFor(r))).status;
  }
  async function record(r: RecordLedgerEntryRequest, token: unknown = tokenFor(r)) {
    return recordLedgerEntry(db, r, { enabled: true, token });
  }

  it('attests lost payment and refund writer results through the actual staged SDK and PG route', async () => {
    for (const r of [request('payment', 6000), request('refund', 2000)]) {
      const token = tokenFor(r);
      const kind = kindOf(r.input);
      const wire = createRecoveryReadHarness(db, actor, kind, token);
      const expected = {
        ...token,
        kind,
        workspaceId: actor.workspaceId,
        memberId: actor.memberId,
      };
      expect(await wire.prepare()).toEqual({ ...expected, status: 'pending' });

      // In-process writer seam only: discard the result; the receipt is the only wire proof.
      await recordLedgerEntry(db, r, { enabled: true, token });
      expect(await wire.status()).toEqual({ ...expected, status: 'committed' });
      expect(await wire.fence()).toEqual({ ...expected, status: 'committed' });
      await expect(recordLedgerEntry(db, r, { enabled: true, token })).rejects.toMatchObject({
        kind: 'unavailable',
      });
      expect(wire.requests).toEqual(['prepare', 'status', 'fence']);
    }
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(2);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(2);
  });

  it('fences a delayed ledger writer through the actual SDK and refuses a removed member', async () => {
    const r = request('payment', 6000);
    const token = tokenFor(r);
    const wire = createRecoveryReadHarness(db, actor, kindOf(r.input), token);
    const expected = {
      ...token,
      kind: kindOf(r.input),
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
    };
    expect(await wire.prepare()).toEqual({ ...expected, status: 'pending' });
    expect(await wire.fence()).toEqual({ ...expected, status: 'definitive_not_committed' });
    await expect(recordLedgerEntry(db, r, { enabled: true, token })).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(await wire.status()).toEqual({ ...expected, status: 'definitive_not_committed' });

    const replacement = await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN);
    const wrongActor = createRecoveryReadHarness(db, actor, kindOf(r.input), token, {
      getCookie: () => 'synthetic_recovery_session=' + replacement.userId,
    });
    await expect(wrongActor.status()).rejects.toMatchObject({ status: 404 });
    expect(wrongActor.requests).toEqual(['status']);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(wire.status()).rejects.toMatchObject({ status: 404 });
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
  });

  it('preserves default legacy exact-key replay without creating recovery receipts', async () => {
    const r = request(),
      first = await recordLedgerEntry(db, r);
    expect(first.replayed).toBe(false);
    expect(await recordLedgerEntry(db, r, { enabled: false })).toEqual({
      ...first,
      replayed: true,
    });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });
  it('records real payment and refund with exact canonical hashes, never replaying a terminal receipt', async () => {
    const payment = request('payment', 6000);
    await prepare(payment);
    expect(await record(payment)).toMatchObject({
      replayed: false,
      entry: { kind: 'payment', amountMinor: 6000 },
      ledger: { netMinor: 6000 },
    });
    expect(await status(payment)).toBe('committed');
    await expect(record(payment)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    const refund = request('refund', 2000);
    await prepare(refund);
    expect(await record(refund)).toMatchObject({
      replayed: false,
      entry: { kind: 'refund', amountMinor: 2000 },
      ledger: { paidMinor: 6000, refundedMinor: 2000, netMinor: 4000 },
    });
    expect(await status(refund)).toBe('committed');
    await expect(record(refund)).rejects.toMatchObject({ kind: 'unavailable' });
    const rows = await db.select().from(orderPaymentEntries);
    expect(rows).toHaveLength(2);
    for (const r of [payment, refund]) {
      expect(rows).toContainEqual(
        expect.objectContaining({
          workspaceId: actor.workspaceId,
          orderId,
          recordedByMemberId: actor.memberId,
          idempotencyKey: r.idempotencyKey,
          requestHash: canonicalHash(r),
        })
      );
    }
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(2);
  });
  it('refuses missing, mismatched or unprepared token and changed canonical amount/order/kind', async () => {
    const r = request();
    await expect(record(r, null)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(record(r, { ...tokenFor(r), operationId: randomUUID() })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(record(r)).rejects.toMatchObject({ kind: 'unavailable' });
    const token = await prepare(r);
    await expect(
      record({ ...r, input: { ...r.input, amountMinor: 4000 } }, token)
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(record({ ...r, orderId: randomUUID() }, token)).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(
      record({ ...r, input: { ...r.input, kind: 'refund' } }, token)
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
    expect(await status(r)).toBe('pending');
  });
  it('refuses a fenced delayed operation and permits fresh preparation', async () => {
    const r = request(),
      token = await prepare(r);
    expect(await fenceOperation(db, actor, token)).toMatchObject({
      status: 'definitive_not_committed',
    });
    await expect(record(r)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
    const fresh = request();
    await prepare(fresh);
    expect(await record(fresh)).toMatchObject({ replayed: false });
  });
  it('refuses wrong session user, different actor, foreign order and removed member', async () => {
    const r = request(),
      token = await prepare(r);
    await expect(record({ ...r, userId: randomUUID() }, token)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    const member = await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN);
    await expect(record({ ...r, ...member }, token)).rejects.toMatchObject({
      kind: 'invalid',
    });
    const foreignTenant = await orderTenant(db);
    const foreign = {
      ...request('refund'),
      orderId: (await createOrder(db, foreignTenant)).order.id,
    };
    await prepare(foreign);
    await expect(record(foreign)).rejects.toMatchObject({ kind: 'not_found' });
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(record(r)).rejects.toMatchObject({ kind: 'forbidden' });
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
    expect((await db.select().from(operationRecoveryReceipts)).map((row) => row.status)).toEqual([
      'pending',
      'pending',
    ]);
  });
  it('concurrent same-token writers commit one ledger entry and reject the duplicate', async () => {
    const r = request();
    await prepare(r);
    const results = await Promise.allSettled([record(r), record(r)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { kind: 'unavailable' },
    });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    expect(await status(r)).toBe('committed');
  });
  it('canonical business rule failures leave pending receipts without ledger writes', async () => {
    const refund = request('refund');
    await prepare(refund);
    await expect(record(refund)).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_PAID',
    });
    expect(await status(refund)).toBe('pending');
    const pay = request('payment', 100000);
    await prepare(pay);
    await expect(record(pay)).rejects.toMatchObject({ code: 'OVERPAYMENT' });
    expect(await status(pay)).toBe('pending');
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
  });
  it('rolls back the actual ledger and trigger-derived payment status if receipt completion fails', async () => {
    const r = request();
    await prepare(r);
    await db.execute(
      sql`create function test_ledger_receipt_fail() returns trigger language plpgsql as $$ begin raise exception 'TEST-ONLY receipt completion refused'; end; $$`
    );
    await db.execute(
      sql`create trigger test_ledger_receipt_fail before update on operation_recovery_receipts for each row execute function test_ledger_receipt_fail()`
    );
    try {
      await expect(record(r)).rejects.toThrow();
      expect(await db.select().from(orderPaymentEntries)).toEqual([]);
      expect((await db.select().from(orders).where(eq(orders.id, orderId)))[0]?.paymentStatus).toBe(
        'unpaid'
      );
      expect(await status(r)).toBe('pending');
    } finally {
      await db.execute(sql`drop trigger test_ledger_receipt_fail on operation_recovery_receipts`);
      await db.execute(sql`drop function test_ledger_receipt_fail()`);
    }
    expect(await record(r)).toMatchObject({ replayed: false });
    expect(await status(r)).toBe('committed');
  });
  it.each(['payment', 'refund'] as const)(
    'blocks recovery-aware legacy %s against pending, fenced and committed registrations',
    async (kind) => {
      // Refunds require an actual funded ledger, not a fake balance.
      if (kind === 'refund') await recordLedgerEntry(db, request('payment', 6000));
      const pending = request(kind, 1000);
      const pendingToken = await prepare(pending);
      const aware = (r: RecordLedgerEntryRequest) =>
        recordLedgerEntry(db, r, { enabled: false, legacyKeyMode: 'recovery-aware' });
      const initial = await db.select().from(orderPaymentEntries);
      await expect(aware(pending)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
      expect(await status(pending)).toBe('pending');
      expect(await db.select().from(orderPaymentEntries)).toEqual(initial);
      await fenceOperation(db, actor, pendingToken);
      await expect(
        aware({ ...pending, idempotencyKey: pending.idempotencyKey.toUpperCase() })
      ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
      expect(await status(pending)).toBe('definitive_not_committed');
      const committed = request(kind, 1000);
      await prepare(committed);
      await expect(record(committed)).resolves.toMatchObject({ replayed: false });
      await expect(aware(committed)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
      expect(await status(committed)).toBe('committed');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(initial.length + 1);
    }
  );

  it.each(['wrong user', 'removed member', 'demoted refund actor'] as const)(
    'does not disclose a registered legacy key to a %s before current authorization',
    async (invalidActor) => {
      const r = request(invalidActor === 'demoted refund actor' ? 'refund' : 'payment');
      await prepare(r);
      const unauthorized = { ...r };
      if (invalidActor === 'wrong user') unauthorized.userId = randomUUID();
      if (invalidActor === 'removed member')
        await db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, actor.memberId));
      if (invalidActor === 'demoted refund actor')
        await db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, actor.memberId));
      // Keep the originally authorized request permission snapshot deliberately stale.
      const aware = (next: RecordLedgerEntryRequest) =>
        recordLedgerEntry(db, next, { enabled: false, legacyKeyMode: 'recovery-aware' });
      for (const idempotencyKey of [
        r.idempotencyKey,
        r.idempotencyKey.toUpperCase(),
        randomUUID(),
        'legacy-key-not-a-recovery-id',
      ]) {
        await expect(aware({ ...unauthorized, idempotencyKey })).rejects.toMatchObject({
          kind: 'forbidden',
        });
      }
      expect(await db.select().from(orderPaymentEntries)).toEqual([]);
      expect((await db.select().from(operationRecoveryReceipts)).map((row) => row.status)).toEqual([
        'pending',
      ]);
      expect((await db.select().from(orders).where(eq(orders.id, orderId)))[0]?.paymentStatus).toBe(
        'unpaid'
      );
    }
  );

  it('preserves aware legacy replay for an unregistered key and refuses a different-kind registration', async () => {
    const r = { ...request(), idempotencyKey: randomUUID().toUpperCase() };
    const aware = (next: RecordLedgerEntryRequest) =>
      recordLedgerEntry(db, next, { enabled: false, legacyKeyMode: 'recovery-aware' });
    const first = await aware(r);
    expect(await aware(r)).toEqual({ ...first, replayed: true });
    const [legacy] = await db.select().from(orderPaymentEntries);
    expect(legacy).toMatchObject({
      idempotencyKey: r.idempotencyKey,
      requestHash: canonicalHash(r),
    });
    const ambiguous = request();
    const otherKind = 'product_create';
    const foreignKindToken = {
      operationId: ambiguous.idempotencyKey,
      fingerprint: createHash('sha256')
        .update(
          operationRecoveryFingerprintPreimage(otherKind, ambiguous.idempotencyKey, 'a'.repeat(64))
        )
        .digest('hex'),
    };
    await expect(prepareOperation(db, actor, otherKind, foreignKindToken)).resolves.toMatchObject({
      status: 'pending',
    });
    await expect(aware(ambiguous)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    expect(await readOperationStatus(db, actor, foreignKindToken)).toMatchObject({
      kind: otherKind,
      status: 'pending',
    });
  });

  it('the actual aware legacy writer owns the common lock before waiting on its old domain lock', async () => {
    const r = request();
    const token = tokenFor(r);
    let writer: Promise<unknown> | undefined;
    let registering: Promise<unknown> | undefined;
    const waitForBlockedAdvisories = async (count: number) => {
      for (let i = 0; i < 250; i++) {
        const [probe] = await db.execute<{ waiting: number }>(
          sql`select count(*)::integer as waiting from pg_locks where locktype='advisory' and not granted and database=(select oid from pg_database where datname=current_database())`
        );
        if ((probe?.waiting ?? 0) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Expected real blocked advisory requests in the disposable database.');
    };
    try {
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${LEDGER_KEY_LOCK_PREFIX + ':' + actor.workspaceId + ':' + r.idempotencyKey},0))`
        );
        writer = recordLedgerEntry(db, r, {
          enabled: false,
          legacyKeyMode: 'recovery-aware',
        }).then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        );
        await waitForBlockedAdvisories(1);
        // The common key cannot be acquired while this legacy writer waits on its old lock.
        expect(
          await db.transaction((probe) =>
            lockOperationKey(probe, actor.workspaceId, r.idempotencyKey, 'try')
          )
        ).toBe(false);
        registering = prepareOperation(db, actor, kindOf(r.input), token).then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        );
        await waitForBlockedAdvisories(2);
        expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
        expect(await readOperationStatus(db, actor, token)).toEqual({
          ...token,
          status: 'unknown',
        });
      });
    } finally {
      // Release the domain blocker on transaction exit and always drain both held promises.
      await Promise.allSettled([writer, registering]);
    }
    expect(await writer).toMatchObject({ value: { replayed: false } });
    expect(await registering).toEqual({ value: { ...token, status: 'unknown' } });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });

  it('does not adopt an existing canonical legacy row after registration has acquired its receipt lock', async () => {
    const r = request(),
      token = await prepare(r);
    let writer: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${LEDGER_KEY_LOCK_PREFIX + ':' + actor.workspaceId + ':' + r.idempotencyKey},0))`
      );
      writer = record(r).then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      // The registered writer reaches the real ledger key lock only after receipt admission and absence check.
      let waiting = false;
      for (let i = 0; i < 250; i++) {
        const [probe] = await tx.execute<{ waiting: boolean }>(
          sql`select exists(select 1 from pg_locks where locktype='advisory' and not granted and database=(select oid from pg_database where datname=current_database())) as waiting`
        );
        if (probe?.waiting) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      // Simulate the already-admitted legacy transaction winning the canonical key lock.
      await tx.insert(orderPaymentEntries).values({
        workspaceId: actor.workspaceId,
        orderId,
        kind: r.input.kind,
        amountMinor: r.input.amountMinor,
        method: r.input.method,
        recordedByMemberId: actor.memberId,
        idempotencyKey: r.idempotencyKey,
        requestHash: canonicalHash(r),
      });
    });
    expect(await writer).toMatchObject({ error: { kind: 'unavailable' } });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    expect(await status(r)).toBe('pending');
    expect(await fenceOperation(db, actor, token)).toMatchObject({
      status: 'unknown',
    });
  });
});
