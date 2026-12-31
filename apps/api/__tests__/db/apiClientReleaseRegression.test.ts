import { randomUUID } from 'node:crypto';

import { API_ERROR_CODES, WorkspaceRole } from '@repo/contracts';
import { customers, inboxChannels, workspaceMembers, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

// Test-only reach into the client package's individual wrapper modules (see utils/releaseHarness.ts).
import { adjustStock } from '../../../../packages/api-client/src/adjustStock';
import {
  getBusinessSettings,
  updateBusinessSettings,
} from '../../../../packages/api-client/src/businessSettings';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import { createProduct } from '../../../../packages/api-client/src/createProduct';
import { searchOrderCustomers } from '../../../../packages/api-client/src/customerPicker';
import { getCustomerErasureImpact } from '../../../../packages/api-client/src/customerPrivacy';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { createIdempotencyKey } from '../../../../packages/api-client/src/idempotencyKeys';
import {
  changeConversationAssignment,
  getConversationAssignment,
  listAssignableMembers,
} from '../../../../packages/api-client/src/inboxAssignment';
import { getOrderDetail } from '../../../../packages/api-client/src/orderDetail';
import { confirmOrder } from '../../../../packages/api-client/src/orderLifecycle';
import {
  changeWorkspaceMemberRole,
  getMemberManagement,
  removeWorkspaceMember,
} from '../../../../packages/api-client/src/workspaceMembers';
import { getWorkspaceWriteCapabilities } from '../../../../packages/api-client/src/workspaceWriteCapabilities';
import { addConversation } from '../utils/assignmentFixtures';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import {
  GATES_CLOSED,
  GATES_OPEN,
  GATES_OPEN_MANUAL,
  createReleaseHarness,
  snapshotRelease,
  type ReleaseGates,
  type ReleaseSide,
} from '../utils/releaseHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Release regression over the merged assignment, member, customer, order, catalog, stock and business-settings
// surfaces. Distinct from apiClientAcceptance (lifecycle, gates, idempotency) and apiClientRollbackAcceptance
// (order, stock, product and payment rollback): every case here is an interaction BETWEEN those surfaces and
// business settings or the actor model, driven through the real typed wrappers into the real routes over a real
// Postgres, with synthetic data only. The conversation assignment routes are merged but not mounted by index.ts,
// so they are exercised here as a staged capability, mounted beside the application by the harness.
const UNIT_PRICE_MINOR = 129900;
const SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};
const SYNTHETIC_SETTINGS_VERSION = '2026-01-01T00:00:00.000Z';
// Manual order creation is open only when its own gate AND the shared order-write gate are both on; every other
// gate stays independent. The first three configurations are the ones a fixture could open by accident.
const GATE_CONFIGURATIONS: [string, ReleaseGates][] = [
  ['all gates closed', GATES_CLOSED],
  ['shared order-write gate only', { ...GATES_CLOSED, orderCreateEnabled: true }],
  ['manual create gate only', { ...GATES_CLOSED, manualOrderCreateEnabled: true }],
  [
    'order-write and manual create gates',
    { ...GATES_CLOSED, orderCreateEnabled: true, manualOrderCreateEnabled: true },
  ],
  ['product create only', { ...GATES_CLOSED, catalogWritesEnabled: true }],
  ['stock adjust only', { ...GATES_CLOSED, stockAdjustEnabled: true }],
];

type Snapshot = Awaited<ReturnType<typeof snapshotRelease>>;
type Shop = { customerId: string; variantId: string; conversationId: string };

describe('release regression: settings, actors, gates and rollback across the merged surfaces', () => {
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

  /** Every table the surfaces touch, minus the named sections, so an allowed write can be shown to leave the rest alone. */
  function without(snapshot: Snapshot, ...sections: (keyof Snapshot)[]) {
    const copy: Partial<Snapshot> = { ...snapshot };
    for (const section of sections) delete copy[section];
    return copy;
  }

  /** Inserts a synthetic connected channel in the workspace and receives one customer message, giving a real conversation. */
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

  /** Seeds the seller's catalog, stock, customer and conversation through the real wrappers (all gates open). */
  async function seedShop(): Promise<Shop & { admin: ReleaseSide }> {
    const { sideFor } = createReleaseHarness(db, GATES_OPEN);
    const admin = sideFor(seller);
    const created = await createProduct(
      admin.client,
      seller.workspaceId,
      {
        name: 'TEST-ONLY Cotton kurta',
        variants: [
          {
            label: 'M / Blue',
            sku: `KUR-${randomUUID().slice(0, 8)}`,
            salePriceMinor: UNIT_PRICE_MINOR,
            purchasePriceMinor: 70000,
            taxBasisPoints: 500,
          },
        ],
      },
      { idempotencyKey: createIdempotencyKey() }
    );
    const variantId = created.product.variants[0]!.id;
    await adjustStock(
      admin.client,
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
    const conversationId = await addWorkspaceConversation(seller.workspaceId);
    return { customerId: customer!.id, variantId, conversationId, admin };
  }

  /** Places an unconfirmed one-line order as the seller's admin with manual creation explicitly open (the only place orders are created). */
  async function placeOrder(shop: Shop, quantity = 2) {
    const manualAdmin = createReleaseHarness(db, GATES_OPEN_MANUAL).sideFor(seller);
    const placed = await createOrder(
      manualAdmin.client,
      seller.workspaceId,
      {
        customerId: shop.customerId,
        lines: [{ variantId: shop.variantId, quantity, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      },
      { idempotencyKey: createIdempotencyKey() }
    );
    return placed.order.id;
  }

  /** Places and confirms a one-line order so stock is reserved and the world has order history to protect. */
  async function placeConfirmedOrder(admin: ReleaseSide, shop: Shop) {
    const orderId = await placeOrder(shop);
    await confirmOrder(admin.client, { workspaceId: seller.workspaceId, orderId });
    return orderId;
  }

  /** Each surface the release adds, called as the given side against the given scope; every call must be refused the same way. */
  function surfaceCalls(
    side: ReleaseSide,
    scope: { workspaceId: string; customerId: string; conversationId: string }
  ) {
    const { workspaceId, customerId, conversationId } = scope;
    return {
      readSettings: () => getBusinessSettings(side.client, workspaceId),
      updateSettings: () =>
        updateBusinessSettings(side.client, workspaceId, {
          expectedVersion: SYNTHETIC_SETTINGS_VERSION,
          name: 'TEST-ONLY Hijack',
        }),
      readMembers: () => getMemberManagement(side.client, workspaceId),
      readPrivacy: () => getCustomerErasureImpact(side.client, { workspaceId, customerId }),
      readAssignment: () =>
        getConversationAssignment(side.assignmentClient, { workspaceId, conversationId }),
      changeAssignment: () =>
        changeConversationAssignment(
          side.assignmentClient,
          { workspaceId, conversationId },
          { assigneeMemberId: null, expectedAssignmentRevision: 0 }
        ),
      assignable: () => listAssignableMembers(side.client, workspaceId),
    };
  }

  describe('tenant and session actor refusal', () => {
    it('refuses a missing session on every surface with 401 and writes nothing', async () => {
      const shop = await seedShop();
      const before = await snapshotRelease(db);
      const anonymous = createReleaseHarness(db, GATES_OPEN).sideFor(null);

      for (const [label, call] of Object.entries(
        surfaceCalls(anonymous, { workspaceId: seller.workspaceId, ...shop })
      )) {
        const error = await expectApiError(call(), 401, API_ERROR_CODES.UNAUTHORIZED);
        expect([label, error.status]).toEqual([label, 401]);
      }
      expect(await snapshotRelease(db)).toEqual(before);
    });

    it("refuses another workspace's admin on every surface with 404, leaks no id, and writes nothing", async () => {
      const shop = await seedShop();
      const before = await snapshotRelease(db);
      const rivalSide = createReleaseHarness(db, GATES_OPEN).sideFor(rival);
      const foreignIds = [
        seller.workspaceId,
        seller.memberId,
        agent.memberId,
        shop.customerId,
        shop.conversationId,
      ];

      for (const [label, call] of Object.entries(
        surfaceCalls(rivalSide, { workspaceId: seller.workspaceId, ...shop })
      )) {
        const error = await expectApiError(call(), 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND);
        const leaked = foreignIds.filter((id) =>
          JSON.stringify({ message: error.message, fields: error.fields }).includes(id)
        );
        expect([label, leaked]).toEqual([label, []]);
      }
      expect(await snapshotRelease(db)).toEqual(before);
    });

    it("refuses another workspace's customer, conversation and member ids from inside a workspace of its own", async () => {
      const shop = await seedShop();
      const before = await snapshotRelease(db);
      const rivalSide = createReleaseHarness(db, GATES_OPEN).sideFor(rival);
      const scope = { workspaceId: rival.workspaceId };

      await expectApiError(
        getCustomerErasureImpact(rivalSide.client, { ...scope, customerId: shop.customerId }),
        404
      );
      await expectApiError(
        getConversationAssignment(rivalSide.assignmentClient, {
          ...scope,
          conversationId: shop.conversationId,
        }),
        404,
        API_ERROR_CODES.CONVERSATION_NOT_FOUND
      );
      await expectApiError(
        changeConversationAssignment(
          rivalSide.assignmentClient,
          { ...scope, conversationId: shop.conversationId },
          { assigneeMemberId: rival.memberId, expectedAssignmentRevision: 0 }
        ),
        404,
        API_ERROR_CODES.CONVERSATION_NOT_FOUND
      );
      expect(await snapshotRelease(db)).toEqual(before);

      // The reverse direction: the seller cannot hand the seller's conversation to the rival workspace's member.
      const admin = createReleaseHarness(db, GATES_OPEN).sideFor(seller);
      await expectApiError(
        changeConversationAssignment(
          admin.assignmentClient,
          { workspaceId: seller.workspaceId, conversationId: shop.conversationId },
          { assigneeMemberId: rival.memberId, expectedAssignmentRevision: 0 }
        ),
        422,
        API_ERROR_CODES.ASSIGNEE_UNAVAILABLE
      );
      expect(await snapshotRelease(db)).toEqual(before);
    });

    it('refuses an agent the settings and privacy surfaces with 403 while the same agent may still assign', async () => {
      const shop = await seedShop();
      const before = await snapshotRelease(db);
      const agentSide = createReleaseHarness(db, GATES_OPEN).sideFor(agent);
      const calls = surfaceCalls(agentSide, { workspaceId: seller.workspaceId, ...shop });

      await expectApiError(calls.readSettings(), 403, API_ERROR_CODES.FORBIDDEN);
      await expectApiError(calls.updateSettings(), 403, API_ERROR_CODES.FORBIDDEN);
      await expectApiError(calls.readPrivacy(), 403, API_ERROR_CODES.FORBIDDEN);
      await expectApiError(
        createProduct(
          agentSide.client,
          seller.workspaceId,
          {
            name: 'TEST-ONLY Refused',
            variants: [{ label: 'One', sku: 'REFUSED-1', salePriceMinor: 100 }],
          },
          { idempotencyKey: createIdempotencyKey() }
        ),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      expect(await snapshotRelease(db)).toEqual(before);

      // Positive control: the refusals above are permission-specific, not a blanket denial of the agent.
      const assigned = await changeConversationAssignment(
        agentSide.assignmentClient,
        { workspaceId: seller.workspaceId, conversationId: shop.conversationId },
        { assigneeMemberId: agent.memberId, expectedAssignmentRevision: 0 }
      );
      expect(assigned).toMatchObject({ assigneeMemberId: agent.memberId, changed: true });
      const after = await snapshotRelease(db);
      expect(without(after, 'conversations')).toEqual(without(before, 'conversations'));
    });

    it('cuts a removed member off from every surface at once and refuses assigning to them, leaving state unchanged', async () => {
      const shop = await seedShop();
      const harness = createReleaseHarness(db, GATES_OPEN);
      const otherConversationId = await addWorkspaceConversation(seller.workspaceId);
      await changeConversationAssignment(
        harness.sideFor(agent).assignmentClient,
        { workspaceId: seller.workspaceId, conversationId: shop.conversationId },
        { assigneeMemberId: agent.memberId, expectedAssignmentRevision: 0 }
      );
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      const before = await snapshotRelease(db);

      const removedSide = harness.sideFor(agent);
      for (const [label, call] of Object.entries(
        surfaceCalls(removedSide, { workspaceId: seller.workspaceId, ...shop })
      )) {
        const error = await expectApiError(call(), 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND);
        expect([label, error.status]).toEqual([label, 404]);
      }
      await expectApiError(
        getWorkspaceWriteCapabilities(removedSide.client, seller.workspaceId),
        404
      );
      await expectApiError(
        createOrder(
          removedSide.client,
          seller.workspaceId,
          {
            customerId: shop.customerId,
            lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
            shippingMinor: 0,
            shippingAddress: SHIPPING_ADDRESS,
          },
          { idempotencyKey: createIdempotencyKey() }
        ),
        404
      );

      // The admin may not hand another conversation to the removed member, and the handler on record is not changed.
      const admin = harness.sideFor(seller);
      await expectApiError(
        changeConversationAssignment(
          admin.assignmentClient,
          { workspaceId: seller.workspaceId, conversationId: otherConversationId },
          { assigneeMemberId: agent.memberId, expectedAssignmentRevision: 0 }
        ),
        422,
        API_ERROR_CODES.ASSIGNEE_UNAVAILABLE
      );
      expect(await snapshotRelease(db)).toEqual(before);
      expect(
        (await listAssignableMembers(admin.client, seller.workspaceId)).map((member) => member.id)
      ).not.toContain(agent.memberId);
    });
  });

  describe('independent gates against settings, members and assignment', () => {
    it.each(GATE_CONFIGURATIONS)(
      'with %s, settings and assignment still write while member writes and every closed order, catalog and stock write refuse with 503',
      async (_label, gates) => {
        const shop = await seedShop();
        const admin = createReleaseHarness(db, gates).sideFor(seller);
        const scope = { workspaceId: seller.workspaceId };
        const manualCreateOpen =
          gates.orderCreateEnabled === true && gates.manualOrderCreateEnabled === true;
        const expectedCapabilities = {
          canCreateOrder: manualCreateOpen,
          canCreateProduct: gates.catalogWritesEnabled,
          canAdjustStock: gates.stockAdjustEnabled,
        };
        expect(await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId)).toMatchObject(
          expectedCapabilities
        );

        // Member administration is gated off in the production wiring whatever the other three gates say.
        const management = await getMemberManagement(admin.client, seller.workspaceId);
        expect(management.writesEnabled).toBe(false);
        for (const member of management.members) {
          expect(member.assignableRoles).toEqual([]);
          expect(member.canRemove).toBe(false);
        }
        const target = management.members.find((member) => member.id === agent.memberId)!;

        // The customer picker only serves manual creation, so it follows the same two gates as the create endpoint.
        const pick = () =>
          searchOrderCustomers(admin.client, seller.workspaceId, { search: 'Asha' });
        if (manualCreateOpen) {
          expect((await pick()).items).toHaveLength(1);
        } else {
          await expectApiError(pick(), 503, API_ERROR_CODES.SERVICE_UNAVAILABLE);
        }
        const before = await snapshotRelease(db);

        await expectApiError(
          changeWorkspaceMemberRole(
            admin.client,
            { ...scope, memberId: agent.memberId },
            { role: WorkspaceRole.MODERATOR, expectedVersion: target.version },
            { idempotencyKey: createIdempotencyKey() }
          ),
          503,
          API_ERROR_CODES.SERVICE_UNAVAILABLE
        );
        await expectApiError(
          removeWorkspaceMember(
            admin.client,
            { ...scope, memberId: agent.memberId },
            { expectedVersion: target.version },
            { idempotencyKey: createIdempotencyKey() }
          ),
          503,
          API_ERROR_CODES.SERVICE_UNAVAILABLE
        );
        if (!gates.catalogWritesEnabled) {
          await expectApiError(
            createProduct(
              admin.client,
              seller.workspaceId,
              {
                name: 'TEST-ONLY Gated',
                variants: [{ label: 'One', sku: 'GATED-1', salePriceMinor: 100 }],
              },
              { idempotencyKey: createIdempotencyKey() }
            ),
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE
          );
        }
        if (!gates.stockAdjustEnabled) {
          await expectApiError(
            adjustStock(
              admin.client,
              { ...scope, variantId: shop.variantId },
              { quantity: 1, reason: 'Gated adjustment' },
              { idempotencyKey: createIdempotencyKey() }
            ),
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE
          );
        }
        if (!manualCreateOpen) {
          await expectApiError(
            createOrder(
              admin.client,
              seller.workspaceId,
              {
                customerId: shop.customerId,
                lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
                shippingMinor: 0,
                shippingAddress: SHIPPING_ADDRESS,
              },
              { idempotencyKey: createIdempotencyKey() }
            ),
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE
          );
        }
        expect(await snapshotRelease(db)).toEqual(before);

        // Business settings have no write gate of their own: they and assignment still write with every commerce gate closed.
        const current = await getBusinessSettings(admin.client, seller.workspaceId);
        const saved = await updateBusinessSettings(admin.client, seller.workspaceId, {
          expectedVersion: current.version,
          name: 'TEST-ONLY Renamed Shop',
        });
        expect(saved).toMatchObject({ name: 'TEST-ONLY Renamed Shop', currency: current.currency });
        const assigned = await changeConversationAssignment(
          admin.assignmentClient,
          { ...scope, conversationId: shop.conversationId },
          { assigneeMemberId: agent.memberId, expectedAssignmentRevision: 0 }
        );
        expect(assigned).toMatchObject({ assigneeMemberId: agent.memberId, changed: true });

        // Neither write touched commerce data, members, or what any gate advertises.
        const after = await snapshotRelease(db);
        expect(without(after, 'workspaces', 'audit', 'conversations')).toEqual(
          without(before, 'workspaces', 'audit', 'conversations')
        );
        expect(await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId)).toMatchObject(
          expectedCapabilities
        );
      }
    );
  });

  describe('manual order creation gate against the shared order-write gate', () => {
    it('opens the picker, capability and create only when both gates are on, and a replay of the same key writes nothing more', async () => {
      const shop = await seedShop();
      const manualAdmin = createReleaseHarness(db, GATES_OPEN_MANUAL).sideFor(seller);
      const defaultAdmin = createReleaseHarness(db, GATES_OPEN).sideFor(seller);

      // Secure default: the shared gates alone never advertise or open manual creation.
      expect(
        await getWorkspaceWriteCapabilities(defaultAdmin.client, seller.workspaceId)
      ).toMatchObject({ canCreateOrder: false, canCreateProduct: true, canAdjustStock: true });

      expect(
        await getWorkspaceWriteCapabilities(manualAdmin.client, seller.workspaceId)
      ).toMatchObject({ canCreateOrder: true, canCreateProduct: true, canAdjustStock: true });
      const picked = await searchOrderCustomers(manualAdmin.client, seller.workspaceId, {
        search: 'Asha',
      });
      expect(picked.items.map((item) => item.customerId)).toEqual([shop.customerId]);

      const before = await snapshotRelease(db);
      const idempotencyKey = createIdempotencyKey();
      const input = {
        customerId: shop.customerId,
        lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      };
      const created = await createOrder(manualAdmin.client, seller.workspaceId, input, {
        idempotencyKey,
      });
      expect(created).toMatchObject({ replayed: false, order: { status: 'new' } });
      const afterCreate = await snapshotRelease(db);
      expect(afterCreate.orders).toHaveLength(before.orders.length + 1);
      // Creating an order reserves nothing: stock only moves at confirmation.
      expect(afterCreate.variants).toEqual(before.variants);
      expect(afterCreate.movements).toEqual(before.movements);

      const replay = await createOrder(manualAdmin.client, seller.workspaceId, input, {
        idempotencyKey,
      });
      expect(replay).toMatchObject({ replayed: true, order: { id: created.order.id } });
      expect(await snapshotRelease(db)).toEqual(afterCreate);
    });

    it('keeps the order lifecycle open under the shared gate alone and closes it under the manual gate alone, refusing create in both', async () => {
      const shop = await seedShop();
      const confirmable = await placeOrder(shop);
      const refusedWhileGated = await placeOrder(shop);
      const sharedOnly = createReleaseHarness(db, {
        ...GATES_CLOSED,
        orderCreateEnabled: true,
      }).sideFor(seller);
      const manualOnly = createReleaseHarness(db, {
        ...GATES_CLOSED,
        manualOrderCreateEnabled: true,
      }).sideFor(seller);
      const createInput = {
        customerId: shop.customerId,
        lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      };
      const before = await snapshotRelease(db);

      // Manual gate alone: neither creating nor advancing an order is open (lifecycle follows the shared gate).
      await expectApiError(
        createOrder(manualOnly.client, seller.workspaceId, createInput, {
          idempotencyKey: createIdempotencyKey(),
        }),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      await expectApiError(
        confirmOrder(manualOnly.client, {
          workspaceId: seller.workspaceId,
          orderId: refusedWhileGated,
        }),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      // Shared gate alone: create is still refused, with the key unspent, but an existing order can be confirmed.
      await expectApiError(
        createOrder(sharedOnly.client, seller.workspaceId, createInput, {
          idempotencyKey: createIdempotencyKey(),
        }),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      expect(await snapshotRelease(db)).toEqual(before);
      for (const side of [sharedOnly, manualOnly]) {
        expect(await getWorkspaceWriteCapabilities(side.client, seller.workspaceId)).toMatchObject({
          canCreateOrder: false,
        });
      }

      const confirmed = await confirmOrder(sharedOnly.client, {
        workspaceId: seller.workspaceId,
        orderId: confirmable,
      });
      expect(confirmed).toMatchObject({ id: confirmable, status: 'confirmed' });
      const after = await snapshotRelease(db);
      expect(after.orders).toHaveLength(before.orders.length);
      expect(after.orders.find((order) => order.id === refusedWhileGated)).toEqual(
        before.orders.find((order) => order.id === refusedWhileGated)
      );
    });
  });

  describe('atomic rollback and unchanged state', () => {
    /** Installs a failing trigger for the duration of one block and always removes it. */
    async function withFailingTrigger(
      name: string,
      timing: string,
      table: string,
      condition: string,
      work: () => Promise<void>
    ) {
      await db.execute(
        sql.raw(`create function public.${name}() returns trigger language plpgsql as $$
        begin raise exception '${name} blocked for test'; end $$`)
      );
      await db.execute(
        sql.raw(
          `create trigger ${name} ${timing} on ${table} for each row ${condition} execute function public.${name}()`
        )
      );
      try {
        await work();
      } finally {
        await db.execute(sql.raw(`drop trigger ${name} on ${table}`));
        await db.execute(sql.raw(`drop function public.${name}()`));
      }
    }

    it('rolls a settings change back when its audit row cannot be written, protecting order history, and then saves once on retry', async () => {
      const shop = await seedShop();
      const orderId = await placeConfirmedOrder(shop.admin, shop);
      const admin = createReleaseHarness(db, GATES_OPEN).sideFor(seller);
      const scope = { workspaceId: seller.workspaceId, orderId };
      const settingsBefore = await getBusinessSettings(admin.client, seller.workspaceId);
      const detailBefore = await getOrderDetail(admin.client, scope);
      const before = await snapshotRelease(db);
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      try {
        await withFailingTrigger(
          'release_block_audit',
          'before insert',
          'audit_events',
          '',
          async () => {
            await expectApiError(
              updateBusinessSettings(admin.client, seller.workspaceId, {
                expectedVersion: settingsBefore.version,
                name: 'TEST-ONLY Should Not Stick',
              }),
              500
            );
          }
        );
      } finally {
        quiet.mockRestore();
      }
      expect(await snapshotRelease(db)).toEqual(before);
      expect(await getBusinessSettings(admin.client, seller.workspaceId)).toEqual(settingsBefore);
      expect(await getOrderDetail(admin.client, scope)).toEqual(detailBefore);

      // The version was not burned: the same version saves once, and order history is still untouched.
      const saved = await updateBusinessSettings(admin.client, seller.workspaceId, {
        expectedVersion: settingsBefore.version,
        name: 'TEST-ONLY Saved After Retry',
      });
      expect(saved.name).toBe('TEST-ONLY Saved After Retry');
      const after = await snapshotRelease(db);
      expect(after.audit).toHaveLength(before.audit.length + 1);
      expect(without(after, 'workspaces', 'audit')).toEqual(without(before, 'workspaces', 'audit'));
      expect(await getOrderDetail(admin.client, scope)).toEqual(detailBefore);
    });

    it('rolls an assignment back when a write after the handler change fails, leaving the handler and revision as they were', async () => {
      const shop = await seedShop();
      const admin = createReleaseHarness(db, GATES_OPEN).sideFor(seller);
      const scope = { workspaceId: seller.workspaceId, conversationId: shop.conversationId };
      const seen = await getConversationAssignment(admin.assignmentClient, scope);
      const before = await snapshotRelease(db);
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      try {
        await withFailingTrigger(
          'release_block_assign',
          'after update',
          'inbox_conversations',
          'when (new.assignee_member_id is distinct from old.assignee_member_id)',
          async () => {
            await expectApiError(
              changeConversationAssignment(admin.assignmentClient, scope, {
                assigneeMemberId: agent.memberId,
                expectedAssignmentRevision: seen.assignmentRevision,
              }),
              500
            );
          }
        );
      } finally {
        quiet.mockRestore();
      }
      expect(await snapshotRelease(db)).toEqual(before);
      expect(await getConversationAssignment(admin.assignmentClient, scope)).toEqual(seen);

      // The revision the caller saw is still current, so the corrected retry applies exactly once.
      const applied = await changeConversationAssignment(admin.assignmentClient, scope, {
        assigneeMemberId: agent.memberId,
        expectedAssignmentRevision: seen.assignmentRevision,
      });
      expect(applied).toMatchObject({
        assigneeMemberId: agent.memberId,
        assignmentRevision: seen.assignmentRevision + 1,
        changed: true,
      });
      const replay = await changeConversationAssignment(admin.assignmentClient, scope, {
        assigneeMemberId: agent.memberId,
        expectedAssignmentRevision: seen.assignmentRevision,
      });
      expect(replay).toMatchObject({
        assignmentRevision: applied.assignmentRevision,
        changed: false,
      });
    });

    it('refuses a stale settings version with 409 and one of two racing saves, writing nothing for the loser and nothing to commerce data', async () => {
      const shop = await seedShop();
      await placeConfirmedOrder(shop.admin, shop);
      const admin = createReleaseHarness(db, GATES_OPEN).sideFor(seller);
      const seen = await getBusinessSettings(admin.client, seller.workspaceId);
      const before = await snapshotRelease(db);

      const outcomes = await Promise.allSettled([
        updateBusinessSettings(admin.client, seller.workspaceId, {
          expectedVersion: seen.version,
          name: 'TEST-ONLY Writer A',
        }),
        updateBusinessSettings(admin.client, seller.workspaceId, {
          expectedVersion: seen.version,
          name: 'TEST-ONLY Writer B',
        }),
      ]);
      const winners = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const losers = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect([winners.length, losers.length]).toEqual([1, 1]);
      expect((losers[0] as PromiseRejectedResult).reason).toMatchObject({
        status: 409,
        code: API_ERROR_CODES.SETTINGS_VERSION_CONFLICT,
      });
      const afterRace = await snapshotRelease(db);
      expect(afterRace.audit).toHaveLength(before.audit.length + 1);
      expect(without(afterRace, 'workspaces', 'audit')).toEqual(
        without(before, 'workspaces', 'audit')
      );

      // A later save from the stale view is refused outright and changes nothing at all.
      await expectApiError(
        updateBusinessSettings(admin.client, seller.workspaceId, {
          expectedVersion: seen.version,
          name: 'TEST-ONLY Stale',
        }),
        409,
        API_ERROR_CODES.SETTINGS_VERSION_CONFLICT
      );
      expect(await snapshotRelease(db)).toEqual(afterRace);
    });
  });
});
