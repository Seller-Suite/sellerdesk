import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  STOCK_REASON_MAX_LENGTH,
  WorkspaceRole,
  type RegisteredWriterCommand,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orderPaymentEntries,
  orders,
  products,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';

import {
  createRegisteredWriterClient,
  dispatchRegisteredWriter,
  type RegisteredWriterOpening,
} from '../../../../packages/api-client/src/registeredWriter';
import { dispatchRegisteredWrite } from '../../src/modules/operationRecovery/registeredWriterService';
import { createRegisteredWriterRoutes } from '../../src/modules/operationRecovery/registeredWriterRoutes';
import type { RecoveryActor } from '../../src/modules/operationRecovery/service';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { hashLedgerRequest } from '../../src/modules/orderPayments/utils';
import { hashOrderRequest, normalizeOrderInput } from '../../src/modules/orders/utils';
import {
  adjustStockInputSchema,
  createProductInputSchema,
} from '../../src/modules/productManagement/schema';
import {
  hashProductRequest,
  hashStockAdjustmentRequest,
} from '../../src/modules/productManagement/utils';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createRecoveryReadHarness } from '../utils/recoverySdkHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const origin = 'http://registered-writer.test';

describe('staged registered writer exact transport through SDK/Hono/disposable PostgreSQL', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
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
    tenant = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    actor = {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      userId: tenant.userId,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    orderId = (await createOrder(db, tenant)).order.id;
    await recordLedgerEntry(db, {
      ...actor,
      orderId,
      idempotencyKey: 'synthetic-seed-payment',
      input: { kind: 'payment', amountMinor: 6000, method: 'upi' },
    });
  });

  function commands() {
    const { workspaceId, memberId } = actor;
    const manual = normalizeOrderInput({
      customerId: tenant.customerId,
      fulfilmentMethod: 'pickup',
      lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 0 }],
      shippingMinor: 0,
    });
    const product = createProductInputSchema.parse({
      name: 'TEST ONLY product',
      variants: [{ label: 'M', sku: 'SDK-REGISTERED-M', salePriceMinor: 1200 }],
    });
    const stock = adjustStockInputSchema.parse({ quantity: 3, reason: ' TEST ONLY carton ' });
    const payment = { kind: 'payment' as const, amountMinor: 1000, method: 'upi' as const };
    const refund = { kind: 'refund' as const, amountMinor: 200, method: 'upi' as const };
    return [
      {
        command: { kind: 'manual_order_create', input: manual },
        hash: hashOrderRequest(workspaceId, memberId, manual),
      },
      {
        command: { kind: 'product_create', input: product },
        hash: hashProductRequest(workspaceId, memberId, product),
      },
      {
        command: { kind: 'stock_adjustment', variantId: tenant.variantId, input: stock },
        hash: hashStockAdjustmentRequest(workspaceId, memberId, tenant.variantId, stock),
      },
      {
        command: { kind: 'payment_record', orderId, input: payment },
        hash: hashLedgerRequest(workspaceId, memberId, orderId, payment),
      },
      {
        command: { kind: 'refund_record', orderId, input: refund },
        hash: hashLedgerRequest(workspaceId, memberId, orderId, refund),
      },
    ] satisfies { command: RegisteredWriterCommand; hash: string }[];
  }

  function tokenFor(command: RegisteredWriterCommand, hash: string): OperationRecoveryToken {
    const operationId = randomUUID();
    return {
      operationId,
      fingerprint: createHash('sha256')
        .update(operationRecoveryFingerprintPreimage(command.kind, operationId, hash))
        .digest('hex'),
    };
  }

  function harness(
    command: RegisteredWriterCommand,
    token: OperationRecoveryToken,
    options: {
      lose?: boolean;
      enabled?: boolean;
      kindEnabled?: boolean;
      getCookie?: () => Promise<string> | string;
    } = {}
  ) {
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, async (headers) => {
      const cookie = headers.get('cookie');
      if (!cookie?.startsWith('synthetic=')) return null;
      return { id: cookie.slice('synthetic='.length), name: 'TEST ONLY', role: 'user' };
    });
    const app = createRegisteredWriterRoutes({
      dispatch: dispatchRegisteredWrite,
      db,
      getSessionUser,
      findMembership,
      enabled: options.enabled,
      isKindEnabled: () => options.kindEnabled ?? true,
    });
    let live = true;
    let calls = 0;
    const client = createRegisteredWriterClient(origin, {
      auth: {
        usesBrowserCookies: false,
        getCookie: options.getCookie ?? (() => 'synthetic=' + actor.userId),
        captureRequestCurrent: () => () => live,
      },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        expect(request.url).toEqual(
          origin + '/api/workspaces/' + actor.workspaceId + '/operation-recovery/dispatch'
        );
        expect(request.method).toEqual('POST');
        expect(init?.cache).toEqual('no-store');
        expect(await request.clone().json()).toEqual({
          ...command,
          ...token,
          expectedMemberId: actor.memberId,
        });
        calls++;
        const response = await app.fetch(request);
        if (options.lose) throw new Error('TEST ONLY lost response');
        return response;
      },
    });
    const opening: RegisteredWriterOpening = Object.freeze({
      ...actor,
      client,
      sessionId: randomUUID(),
      token,
      kind: command.kind,
    });
    const recovery = createRecoveryReadHarness(db, actor, command.kind, token);
    return {
      app,
      recovery,
      calls: () => calls,
      retire: () => {
        live = false;
      },
      dispatch: () =>
        dispatchRegisteredWriter(client, opening, (value) => live && value === opening, command),
    };
  }

  async function counts() {
    return [
      await db.select().from(orders),
      await db.select().from(products),
      await db.select().from(stockMovements),
      await db.select().from(orderPaymentEntries),
    ].map((rows) => rows.length);
  }

  it('dispatches all five exactly once and checks receipt status after losing each response', async () => {
    const before = await counts();
    for (const { command, hash } of commands()) {
      const token = tokenFor(command, hash);
      const h = harness(command, token, { enabled: true, lose: true });
      expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
      await expect(h.dispatch()).rejects.toThrow('retain the token');
      expect(await h.recovery.status()).toEqual(h.recovery.expected('committed'));
      const after = await counts();
      await expect(harness(command, token, { enabled: true }).dispatch()).rejects.toMatchObject({
        status: 409,
      });
      expect(await counts()).toEqual(after);
    }
    const after = await counts();
    expect(after).toEqual(before.map((n, i) => n + (i === 3 ? 2 : 1)));
    const receipts = await db.select().from(operationRecoveryReceipts);
    expect(receipts).toHaveLength(5);
    expect(receipts.every((row) => row.status === 'committed')).toBe(true);
  });

  it('successful acknowledgement includes only exact identity/pair; receipt remains authoritative', async () => {
    const { command, hash } = commands()[1]!;
    const token = tokenFor(command, hash);
    const h = harness(command, token, { enabled: true });
    expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
    expect(await h.dispatch()).toEqual({
      ...token,
      kind: command.kind,
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      ack: 'dispatched',
    });
    expect(await h.recovery.status()).toEqual(h.recovery.expected('committed'));
  });

  it('refuses disabled route, absent receipt, fenced receipt and member retirement without writes', async () => {
    const before = await counts();
    const { command, hash } = commands()[0]!;
    const token = tokenFor(command, hash);
    const disabled = harness(command, token);
    expect(await disabled.recovery.prepare()).toEqual(disabled.recovery.expected('pending'));
    await expect(disabled.dispatch()).rejects.toMatchObject({ status: 503 });
    const absent = harness(command, tokenFor(command, hash), { enabled: true });
    await expect(absent.dispatch()).rejects.toMatchObject({ status: 409 });
    const h = harness(command, token, { enabled: true });
    expect(await h.recovery.fence()).toEqual(h.recovery.expected('definitive_not_committed'));
    await expect(h.dispatch()).rejects.toMatchObject({ status: 409 });
    const retired = harness(command, tokenFor(command, hash), { enabled: true });
    expect(await retired.recovery.prepare()).toEqual(retired.recovery.expected('pending'));
    retired.retire();
    await expect(retired.dispatch()).rejects.toThrow('retired');
    expect(retired.calls()).toBe(0);
    expect(await counts()).toEqual(before);
  });
  it('rejects tampered member, query, body, fingerprint and demoted current permission without a write', async () => {
    const before = await counts();
    const { command, hash } = commands()[1]!;
    const token = tokenFor(command, hash);
    const h = harness(command, token, { enabled: true });
    expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
    const body = { ...command, ...token, expectedMemberId: actor.memberId };
    const post = (data: unknown, query = '') =>
      h.app.request(
        origin + '/api/workspaces/' + actor.workspaceId + '/operation-recovery/dispatch' + query,
        {
          method: 'POST',
          headers: { cookie: 'synthetic=' + actor.userId, 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }
      );
    for (const [data, query, status] of [
      [{ ...body, expectedMemberId: randomUUID() }, '', 404],
      [body, '?token=PRIVATE', 422],
      [{ ...body, input: { ...command.input, extra: 'PRIVATE' } }, '', 422],
      [{ ...body, fingerprint: 'f'.repeat(64) }, '', 422],
    ] as const) {
      const result = await post(data, query);
      expect(result.status).toBe(status);
      expect(result.headers.get('cache-control')).toContain('no-store');
      expect(await result.text()).not.toContain('PRIVATE');
    }
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, actor.memberId));
    const refused = await post(body);
    expect(refused.status).toBe(403);
    expect(await counts()).toEqual(before);
    const [receipt] = await db.select().from(operationRecoveryReceipts);
    expect(receipt?.status).toBe('pending');
  });

  it('rejects noncanonical workspace case before mutation, then allows the identical canonical request', async () => {
    const before = await counts();
    const { command, hash } = commands()[1]!;
    const token = tokenFor(command, hash);
    const h = harness(command, token, { enabled: true });
    expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
    const noncanonical = actor.workspaceId.toUpperCase();
    expect(noncanonical).not.toEqual(actor.workspaceId);
    const uppercase = await h.app.request(
      origin + '/api/workspaces/' + noncanonical + '/operation-recovery/dispatch',
      {
        method: 'POST',
        headers: { cookie: 'synthetic=' + actor.userId, 'content-type': 'application/json' },
        body: JSON.stringify({ ...command, ...token, expectedMemberId: actor.memberId }),
      }
    );
    expect(uppercase.status).toBe(404);
    expect(uppercase.headers.get('cache-control')).toBe('private, no-store');
    expect(await uppercase.text()).not.toContain(token.fingerprint);
    expect(await counts()).toEqual(before);
    expect(await h.recovery.status()).toEqual(h.recovery.expected('pending'));
    expect(await h.dispatch()).toMatchObject({ workspaceId: actor.workspaceId, ack: 'dispatched' });
    expect(await h.recovery.status()).toEqual(h.recovery.expected('committed'));
    expect(await counts()).toEqual(before.map((n, i) => n + (i === 1 ? 1 : 0)));
  });

  it('rejects a bounded oversized stock reason before changing any business state or receipt', async () => {
    const before = await counts();
    const { command, hash } = commands()[2]!;
    if (command.kind !== 'stock_adjustment') throw new Error('Expected stock command');
    const token = tokenFor(command, hash);
    const h = harness(command, token, { enabled: true });
    expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
    const response = await h.app.request(
      origin + '/api/workspaces/' + actor.workspaceId + '/operation-recovery/dispatch',
      {
        method: 'POST',
        headers: { cookie: 'synthetic=' + actor.userId, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...command,
          ...token,
          expectedMemberId: actor.memberId,
          input: { quantity: 1, reason: 'x'.repeat(STOCK_REASON_MAX_LENGTH) + '@x' },
        }),
      }
    );
    expect(response.status).toBe(422);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain(token.fingerprint);
    expect(await h.recovery.status()).toEqual(h.recovery.expected('pending'));
    expect(await counts()).toEqual(before);
  });

  it('refuses acknowledgement after session retirement following a real committed write', async () => {
    const { command, hash } = commands()[1]!;
    const token = tokenFor(command, hash);
    const recovery = createRecoveryReadHarness(db, actor, command.kind, token);
    expect(await recovery.prepare()).toEqual(recovery.expected('pending'));
    let live = true;
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, async () =>
      live ? { id: actor.userId, name: 'TEST ONLY', role: 'user' } : null
    );
    const app = createRegisteredWriterRoutes({
      db,
      getSessionUser,
      findMembership,
      enabled: true,
      isKindEnabled: () => true,
      dispatch: async (...args) => {
        await dispatchRegisteredWrite(...args);
        live = false;
      },
    });
    const result = await app.request(
      origin + '/api/workspaces/' + actor.workspaceId + '/operation-recovery/dispatch',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...command, ...token, expectedMemberId: actor.memberId }),
      }
    );
    expect(result.status).toBe(401);
    expect(await result.text()).not.toContain(token.fingerprint);
    expect(await recovery.status()).toEqual(recovery.expected('committed'));
  });
  it('independently closed business gates deny each registered kind; status and fence remain available', async () => {
    const before = await counts();
    for (const { command, hash } of commands()) {
      const token = tokenFor(command, hash);
      const h = harness(command, token, { enabled: true, kindEnabled: false });
      expect(await h.recovery.prepare()).toEqual(h.recovery.expected('pending'));
      await expect(h.dispatch()).rejects.toMatchObject({ status: 503 });
      expect(await h.recovery.status()).toEqual(h.recovery.expected('pending'));
      expect(await h.recovery.fence()).toEqual(h.recovery.expected('definitive_not_committed'));
    }
    expect(await counts()).toEqual(before);
  });
});
