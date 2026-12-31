import { randomUUID } from 'node:crypto';

import { API_ERROR_CODES, UserRole, WorkspaceRole } from '@repo/contracts';
import { customers, inboxChannels, users, workspaceMembers, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

// Test-only reach into the client package's individual wrapper modules (see utils/restartHarness.ts).
import { requestAiProposal } from '../../../../packages/api-client/src/aiCopilot';
import { adjustStock } from '../../../../packages/api-client/src/adjustStock';
import type { ApiClient } from '../../../../packages/api-client/src/client';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import { createProduct } from '../../../../packages/api-client/src/createProduct';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { createIdempotencyKey } from '../../../../packages/api-client/src/idempotencyKeys';
import { getOrderDetail } from '../../../../packages/api-client/src/orderDetail';
import {
  confirmOrder,
  recordOrderPayment,
} from '../../../../packages/api-client/src/orderLifecycle';
import { getPaymentHistory } from '../../../../packages/api-client/src/paymentHistory';
import { getReceiptHealth } from '../../../../packages/api-client/src/receiptHealth';
import { getWorkspaceWriteCapabilities } from '../../../../packages/api-client/src/workspaceWriteCapabilities';
import { addConversation } from '../utils/assignmentFixtures';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { snapshotRelease } from '../utils/releaseHarness';
import { bootApi } from '../utils/restartHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// W42: a bounded cross-surface acceptance of what survives a process restart, built on the production composition
// (real env parser and gate helpers, the real session reader over the real users table, the mounted admin users route,
// the AI route with no provider, setup readiness), driven through the real typed wrappers over a real Postgres. Distinct
// from #129 (release regression: one process, gates as literals) and #113 (wrapper lifecycle and rollback): every case
// here restarts the process, i.e. boots the API again from a freshly parsed environment over the same database.
// The Better Auth cookie lookup is the only part replaced. No provider is called and nothing is sent; all data is synthetic.
const OPEN_FLAGS = {
  ORDERS_CREATE_ENABLED: 'true',
  ORDERS_MANUAL_CREATE_ENABLED: 'true',
  CATALOG_WRITES_ENABLED: 'true',
  STOCK_ADJUST_ENABLED: 'true',
};
const SYNTHETIC_SECRETS = {
  META_APP_SECRET: 'w42-synthetic-app-secret-value',
  META_WEBHOOK_VERIFY_TOKEN: 'w42-synthetic-verify-token-value',
  INBOX_SECRETS_ENCRYPTION_KEY: 'w42-synthetic-secrets-key-value',
  INBOX_SECRETS_KEY_ID: 'w42-key-1',
};
const SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};
const PAYMENT = { amountMinor: 1000, method: 'upi' as const };
const SERVICE_UNAVAILABLE = API_ERROR_CODES.SERVICE_UNAVAILABLE;
const ADMIN_USER_KEYS = ['createdAt', 'email', 'emailVerified', 'id', 'name', 'role'];

type World = { orderId: string; conversationId: string; customerId: string; variantId: string };

describe('restart acceptance over the production composition and a real Postgres', () => {
  let test: TestDatabase;
  let db: Database;
  let seller: CatalogActor;
  let agent: CatalogActor;
  let rival: CatalogActor;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    seller = await catalogTenant(db, WorkspaceRole.ADMIN);
    agent = await addCatalogMember(db, seller.workspaceId, WorkspaceRole.AGENT);
    rival = await catalogTenant(db, WorkspaceRole.ADMIN);
  });

  /** Runs a call that must be refused and returns the ApiError after checking its status and optional code. */
  async function expectApiError(work: Promise<unknown>, status: number, code?: string) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, ...(code ? { code } : {}) });
    return error as ApiError;
  }

  /** Receives one synthetic customer message on a fresh connected channel, giving the AI route a real conversation. */
  async function addWorkspaceConversation(workspaceId: string) {
    const [channel] = await db
      .insert(inboxChannels)
      .values({
        workspaceId,
        displayName: 'Test',
        type: 'whatsapp',
        providerIdentityRef: randomUUID(),
        status: 'connected',
        isCoexistence: true,
        connectedAt: new Date(0),
      })
      .returning();
    return addConversation(db, workspaceId, channel!.id);
  }

  /** In a process with every write gate explicitly open: seeds catalog, stock and customer, then places and confirms one order. */
  async function seedWorld(): Promise<World> {
    const open = bootApi(db, OPEN_FLAGS);
    const admin = open.sideFor(seller);
    const created = await createProduct(
      admin,
      seller.workspaceId,
      {
        name: 'TEST-ONLY Cotton kurta',
        variants: [
          {
            label: 'M / Blue',
            sku: `KUR-${randomUUID().slice(0, 8)}`,
            salePriceMinor: 129900,
            purchasePriceMinor: 70000,
            taxBasisPoints: 500,
          },
        ],
      },
      { idempotencyKey: createIdempotencyKey() }
    );
    const variantId = created.product.variants[0]!.id;
    await adjustStock(
      admin,
      { workspaceId: seller.workspaceId, variantId },
      { quantity: 10, reason: 'Opening stock count' },
      { idempotencyKey: createIdempotencyKey() }
    );
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: seller.workspaceId,
        displayName: 'TEST-ONLY Asha Acceptance',
        phoneE164: '+12025550142',
      })
      .returning();
    const placed = await createOrder(
      admin,
      seller.workspaceId,
      {
        customerId: customer!.id,
        lines: [{ variantId, quantity: 2, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      },
      { idempotencyKey: createIdempotencyKey() }
    );
    await confirmOrder(admin, { workspaceId: seller.workspaceId, orderId: placed.order.id });
    return {
      orderId: placed.order.id,
      conversationId: await addWorkspaceConversation(seller.workspaceId),
      customerId: customer!.id,
      variantId,
    };
  }

  /** The order scope for the seller's workspace. */
  function scopeOf(world: World) {
    return { workspaceId: seller.workspaceId, orderId: world.orderId };
  }

  /** Reads one order's first payment-history page through the real wrapper. */
  function historyOf(client: ApiClient, world: World) {
    return getPaymentHistory(client, scopeOf(world), { limit: 20 });
  }

  /** Installs a failing trigger for the duration of one block and always removes it. */
  async function withFailingTrigger(
    name: string,
    table: string,
    work: () => Promise<void>
  ): Promise<void> {
    await db.execute(
      sql.raw(`create function public.${name}() returns trigger language plpgsql as $$
      begin raise exception '${name} blocked for test'; end $$`)
    );
    await db.execute(
      sql.raw(
        `create trigger ${name} after insert on ${table} for each row execute function public.${name}()`
      )
    );
    try {
      await work();
    } finally {
      await db.execute(sql.raw(`drop trigger ${name} on ${table}`));
      await db.execute(sql.raw(`drop function public.${name}()`));
    }
  }

  it('boots closed from defaults, opens only what the restarted environment names, and keeps the AI route unavailable on every boot', async () => {
    const conversationId = await addWorkspaceConversation(seller.workspaceId);
    const scope = { workspaceId: seller.workspaceId, conversationId };

    const closed = bootApi(db);
    const closedAdmin = closed.sideFor(seller);
    expect(closed.writeGates).toEqual({
      orderCreateEnabled: false,
      manualOrderCreateEnabled: false,
      catalogWritesEnabled: false,
      stockAdjustEnabled: false,
    });
    expect(await getWorkspaceWriteCapabilities(closedAdmin, seller.workspaceId)).toMatchObject({
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
    const before = await snapshotRelease(db);
    await expectApiError(
      createProduct(
        closedAdmin,
        seller.workspaceId,
        {
          name: 'TEST-ONLY Gated',
          variants: [{ label: 'One', sku: 'W42-GATED', salePriceMinor: 100 }],
        },
        { idempotencyKey: createIdempotencyKey() }
      ),
      503,
      SERVICE_UNAVAILABLE
    );
    // No provider is approved: a real conversation and an unknown one get the same 503, and nothing is read or saved.
    await expectApiError(requestAiProposal(closedAdmin, scope), 503, SERVICE_UNAVAILABLE);
    await expectApiError(
      requestAiProposal(closedAdmin, { ...scope, conversationId: randomUUID() }),
      503,
      SERVICE_UNAVAILABLE
    );
    expect(closed.conversationAccessCalls()).toBe(0);
    expect(await snapshotRelease(db)).toEqual(before);

    // Setup readiness is presence flags only: nothing is verified against Meta, so it can never claim ready.
    const closedHealth = await getReceiptHealth(closedAdmin, { workspaceId: seller.workspaceId });
    const stateOf = (health: typeof closedHealth, key: string) =>
      health.checks.find((check) => check.key === key)?.state;
    for (const key of ['webhookVerifyToken', 'appSecret', 'secretsEncryption']) {
      expect([key, stateOf(closedHealth, key)]).toEqual([key, 'attention']);
    }
    expect(stateOf(closedHealth, 'providerPermissions')).toBe('not_checked');
    expect(closedHealth.providerVerification).toBe('unverified');

    // Restart: the new environment names every gate and the secrets, and nothing else changes.
    const restarted = bootApi(db, { ...OPEN_FLAGS, ...SYNTHETIC_SECRETS });
    const restartedAdmin = restarted.sideFor(seller);
    expect(await getWorkspaceWriteCapabilities(restartedAdmin, seller.workspaceId)).toMatchObject({
      canCreateOrder: true,
      canCreateProduct: true,
      canAdjustStock: true,
    });
    const health = await getReceiptHealth(restartedAdmin, { workspaceId: seller.workspaceId });
    for (const key of ['webhookVerifyToken', 'appSecret', 'secretsEncryption']) {
      expect([key, stateOf(health, key)]).toEqual([key, 'ok']);
    }
    expect(stateOf(health, 'providerPermissions')).toBe('not_checked');
    expect(health.providerVerification).toBe('unverified');
    expect(health.overall).not.toBe('ready');
    const serialized = JSON.stringify(health);
    for (const secret of Object.values(SYNTHETIC_SECRETS)) {
      expect(serialized).not.toContain(secret);
    }

    // No flag opens the AI route: it still answers 503 and still reads nothing.
    await expectApiError(requestAiProposal(restartedAdmin, scope), 503, SERVICE_UNAVAILABLE);
    expect(restarted.conversationAccessCalls()).toBe(0);
    await createProduct(
      restartedAdmin,
      seller.workspaceId,
      {
        name: 'TEST-ONLY Opened',
        variants: [{ label: 'One', sku: 'W42-OPEN', salePriceMinor: 100 }],
      },
      { idempotencyKey: createIdempotencyKey() }
    );
  });

  it('keeps orders, payments and payment keys across restarts: a closed restart reads but refuses writes, and a reopened one replays the key', async () => {
    const world = await seedWorld();
    const open = bootApi(db, OPEN_FLAGS);
    const key = createIdempotencyKey();
    const recorded = await recordOrderPayment(open.sideFor(seller), scopeOf(world), PAYMENT, key);
    expect(recorded.replayed).toBe(false);
    const afterPayment = await snapshotRelease(db);
    expect(afterPayment.payments).toHaveLength(1);

    // Restart with every gate closed: private reads still work for the admin and the agent, writes answer 503.
    const closed = bootApi(db);
    const closedAdmin = closed.sideFor(seller);
    expect(await getOrderDetail(closedAdmin, scopeOf(world))).toMatchObject({
      id: world.orderId,
      paymentStatus: 'partially_paid',
    });
    expect((await historyOf(closedAdmin, world)).items).toHaveLength(1);
    expect((await historyOf(closed.sideFor(agent), world)).items).toHaveLength(1);
    await expectApiError(
      recordOrderPayment(closedAdmin, scopeOf(world), PAYMENT, key),
      503,
      SERVICE_UNAVAILABLE
    );
    await expectApiError(
      recordOrderPayment(closedAdmin, scopeOf(world), PAYMENT, createIdempotencyKey()),
      503,
      SERVICE_UNAVAILABLE
    );
    expect(await snapshotRelease(db)).toEqual(afterPayment);

    // Restart open again: the same key is a replay (the key is durable, not process memory) and writes nothing more.
    const reopened = bootApi(db, OPEN_FLAGS);
    const replay = await recordOrderPayment(reopened.sideFor(seller), scopeOf(world), PAYMENT, key);
    expect(replay.replayed).toBe(true);
    expect(await snapshotRelease(db)).toEqual(afterPayment);
    await recordOrderPayment(
      reopened.sideFor(seller),
      scopeOf(world),
      PAYMENT,
      createIdempotencyKey()
    );
    expect((await historyOf(reopened.sideFor(seller), world)).items).toHaveLength(2);

    // A member removed while the process was down is refused the private reads on the next boot.
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    const afterRemoval = bootApi(db, OPEN_FLAGS);
    await expectApiError(historyOf(afterRemoval.sideFor(agent), world), 404);
    await expectApiError(
      getReceiptHealth(afterRemoval.sideFor(agent), { workspaceId: seller.workspaceId }),
      404
    );
  });

  it('rolls a failed payment back, then the restarted process records the same key once and a second restart replays it', async () => {
    const world = await seedWorld();
    const open = bootApi(db, OPEN_FLAGS);
    const key = createIdempotencyKey();
    const before = await snapshotRelease(db);
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await withFailingTrigger('w42_block_payment', 'order_payment_entries', async () => {
        await expectApiError(
          recordOrderPayment(open.sideFor(seller), scopeOf(world), PAYMENT, key),
          500
        );
      });
    } finally {
      quiet.mockRestore();
    }
    expect(await snapshotRelease(db)).toEqual(before);
    expect((await historyOf(open.sideFor(seller), world)).items).toHaveLength(0);

    // The key was not burned by the failure, even across a restart: the retry records exactly once.
    const restarted = bootApi(db, OPEN_FLAGS);
    const retried = await recordOrderPayment(
      restarted.sideFor(seller),
      scopeOf(world),
      PAYMENT,
      key
    );
    expect(retried.replayed).toBe(false);
    const afterRetry = await snapshotRelease(db);
    expect(afterRetry.payments).toHaveLength(1);

    const restartedAgain = bootApi(db, OPEN_FLAGS);
    expect(
      (await recordOrderPayment(restartedAgain.sideFor(seller), scopeOf(world), PAYMENT, key))
        .replayed
    ).toBe(true);
    expect(await snapshotRelease(db)).toEqual(afterRetry);
    expect((await historyOf(restartedAgain.sideFor(seller), world)).items).toHaveLength(1);
  });

  it('serves the mounted admin users route from the live account row, separately from workspace membership, across a restart', async () => {
    const token = randomUUID().replaceAll('-', '').slice(0, 12);
    const [globalAdmin] = await db
      .insert(users)
      .values({
        email: `${token}@example.test`,
        name: 'TEST-ONLY Global Admin',
        username: `admin_${token}`,
        role: UserRole.ADMIN,
        emailVerified: true,
      })
      .returning();
    const first = bootApi(db);

    // No session: 401. The seller's account is an unverified plain user: the admin route requires a verified email (401),
    // while the workspace routes never did, so the same account already reads its own workspace.
    expect((await first.adminUsers(null)).status).toBe(401);
    expect((await first.adminUsers(seller.userId)).status).toBe(401);
    expect(
      await getWorkspaceWriteCapabilities(first.sideFor(seller), seller.workspaceId)
    ).toMatchObject({ workspaceId: seller.workspaceId });
    // Once verified but still not an administrator: 403.
    await db.update(users).set({ emailVerified: true }).where(eq(users.id, seller.userId));
    expect((await first.adminUsers(seller.userId)).status).toBe(403);

    const listed = await first.adminUsers(globalAdmin!.id);
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('private, no-store');
    const body = (await listed.json()) as {
      users: Record<string, unknown>[];
      hasNextPage: boolean;
    };
    expect(body.users.length).toBeGreaterThanOrEqual(3);
    for (const user of body.users) {
      expect(Object.keys(user).sort()).toEqual(ADMIN_USER_KEYS);
    }
    expect((await first.adminUsers(globalAdmin!.id, 'page=0')).status).toBe(400);

    // A global administrator is not a workspace member: the workspace answers 404, and no data comes back.
    const before = await snapshotRelease(db);
    await expectApiError(
      getWorkspaceWriteCapabilities(
        first.sideFor({ ...seller, userId: globalAdmin!.id }),
        seller.workspaceId
      ),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectApiError(
      getReceiptHealth(first.sideFor({ ...seller, userId: globalAdmin!.id }), {
        workspaceId: seller.workspaceId,
      }),
      404
    );
    expect(await snapshotRelease(db)).toEqual(before);

    // Demoted while the process was down: the restarted process reads the live row and refuses at once.
    await db.update(users).set({ role: UserRole.USER }).where(eq(users.id, globalAdmin!.id));
    const restarted = bootApi(db);
    expect((await restarted.adminUsers(globalAdmin!.id)).status).toBe(403);
    expect((await restarted.adminUsers(null)).status).toBe(401);
  });

  it('accepts the legacy and the canonical web URL names alike, refuses a conflicting pair without composing anything, and leaves a running process untouched', async () => {
    const world = await seedWorld();
    const URL_A = 'https://app.w42-a.example.test';
    const URL_B = 'https://app.w42-b.example.test';
    const running = bootApi(db, OPEN_FLAGS);
    const canonical = bootApi(db, { ...OPEN_FLAGS, SELLERSET_WEB_URL: URL_A });
    const legacy = bootApi(db, { ...OPEN_FLAGS, SELLERDESK_WEB_URL: URL_A });
    for (const booted of [canonical, legacy]) {
      expect([booted.env.SELLERSET_WEB_URL, booted.env.SELLERDESK_WEB_URL]).toEqual([URL_A, URL_A]);
    }

    // Behaviour is identical whichever name the deployment still uses.
    const answers = async (booted: ReturnType<typeof bootApi>) => {
      const client = booted.sideFor(seller);
      return {
        capabilities: await getWorkspaceWriteCapabilities(client, seller.workspaceId),
        history: await historyOf(client, world),
        order: await getOrderDetail(client, scopeOf(world)),
      };
    };
    expect(await answers(legacy)).toEqual(await answers(canonical));

    // A conflicting pair stops the boot, names the variables only (never the URLs), and touches nothing.
    const before = await snapshotRelease(db);
    let failure: unknown;
    try {
      bootApi(db, { ...OPEN_FLAGS, SELLERSET_WEB_URL: URL_A, SELLERDESK_WEB_URL: URL_B });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain('SELLERSET_WEB_URL');
    expect(message).toContain('SELLERDESK_WEB_URL');
    expect(message).not.toContain(URL_A);
    expect(message).not.toContain(URL_B);
    expect(await snapshotRelease(db)).toEqual(before);
    expect((await answers(running)).capabilities).toMatchObject({ canCreateOrder: true });
  });

  it.each([
    ['a closed boot', {}],
    ['an open boot', { ...OPEN_FLAGS, ...SYNTHETIC_SECRETS }],
  ])(
    'refuses another workspace on %s without revealing what is unavailable or configured',
    async (_label, flags) => {
      const world = await seedWorld();
      const booted = bootApi(db, flags);
      const rivalSide = booted.sideFor(rival);
      const before = await snapshotRelease(db);

      // The workspace check comes before the gates: a stranger never learns the AI route is unconfigured or a gate is closed.
      await expectApiError(
        requestAiProposal(rivalSide, {
          workspaceId: seller.workspaceId,
          conversationId: world.conversationId,
        }),
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND
      );
      await expectApiError(getWorkspaceWriteCapabilities(rivalSide, seller.workspaceId), 404);
      await expectApiError(getReceiptHealth(rivalSide, { workspaceId: seller.workspaceId }), 404);
      await expectApiError(historyOf(rivalSide, world), 404);
      // Inside its own workspace the seller's order is still one not-found, whether or not it exists.
      await expectApiError(
        getPaymentHistory(
          rivalSide,
          { workspaceId: rival.workspaceId, orderId: world.orderId },
          { limit: 20 }
        ),
        404
      );
      expect(booted.conversationAccessCalls()).toBe(0);
      expect(await snapshotRelease(db)).toEqual(before);
    }
  );
});
