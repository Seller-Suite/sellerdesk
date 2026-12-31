import { WorkspaceRole } from '@repo/contracts';
import {
  inboxContacts,
  inboxConversations,
  inboxMessages,
  orders,
  productVariants,
  stockMovements,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { createTransportAgentProvider } from '../../src/modules/aiAgent/providerTransport';
import {
  createAgentCatalogResolver,
  createAgentConversationAccess,
  createAgentHistoryReader,
} from '../../src/modules/aiAgent/repository';
import { createAiAgentRoutes } from '../../src/modules/aiAgent/routes';
import { orderTenant } from '../utils/orderFixtures';
import { createSyntheticTransport, proposalAnswer } from '../utils/syntheticAgentTransport';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Tenant = Awaited<ReturnType<typeof orderTenant>>;

describe('AI copilot over a synthetic provider transport (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
  });

  /** Creates one synthetic conversation in the tenant and returns its id. */
  async function seedConversation(tenant: Tenant, identityRef: string) {
    const [contact] = await db
      .insert(inboxContacts)
      .values({ workspaceId: tenant.workspaceId, channelId: tenant.channelId, identityRef })
      .returning();
    const [conversation] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: tenant.workspaceId,
        channelId: tenant.channelId,
        contactId: contact!.id,
        sortAt: new Date(),
      })
      .returning();
    return conversation!.id;
  }

  /** Adds one message in order, with a delivery state that satisfies the table's origin rules. */
  async function addMessage(
    tenant: Tenant,
    conversationId: string,
    content: string,
    seed: { origin?: 'customer' | 'seller'; isPrivate?: boolean } = {}
  ) {
    const origin = seed.origin ?? 'customer';
    const isPrivate = seed.isPrivate ?? false;
    await db.insert(inboxMessages).values({
      workspaceId: tenant.workspaceId,
      channelId: tenant.channelId,
      conversationId,
      seq: sql`nextval('inbox_item_seq')`,
      direction: origin === 'customer' ? 'incoming' : 'outgoing',
      origin,
      kind: 'text',
      isPrivate,
      isDeleted: false,
      deliveryStatus: origin === 'seller' && !isPrivate ? 'sent' : null,
      content,
      providerCreatedAt: new Date(),
    });
  }

  /** The route over the real readers and the real adapter; only the transport is synthetic. */
  function buildApp(tenant: Tenant, transport: ReturnType<typeof createSyntheticTransport>) {
    const aiAgentRoutes = createAiAgentRoutes({
      getSessionUser: async () => ({ id: 'user-1', name: 'Seller', role: 'user' }),
      findMembership: async (workspaceId) =>
        workspaceId === tenant.workspaceId
          ? { memberId: tenant.memberId, role: WorkspaceRole.AGENT }
          : null,
      conversationAccess: createAgentConversationAccess(db),
      agent: {
        provider: createTransportAgentProvider(transport),
        history: createAgentHistoryReader(db),
        catalog: createAgentCatalogResolver(db),
        timeoutMs: 5_000,
      },
    });
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      aiAgentRoutes,
    });
  }

  /** The path of the proposal endpoint for one conversation in a workspace. */
  const pathFor = (workspaceId: string, conversationId: string) =>
    `/api/workspaces/${workspaceId}/ai-copilot/conversations/${conversationId}/proposals`;

  /** Counts every table an agent action could change, so a test can prove nothing was written. */
  async function writeSurface(tenant: Tenant) {
    const [variant] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    /** Counts the rows of one table. */
    const count = async (table: typeof orders | typeof stockMovements | typeof inboxMessages) =>
      (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0]!.n;
    return {
      variant,
      orders: await count(orders),
      stockMovements: await count(stockMovements),
      messages: await count(inboxMessages),
    };
  }

  it('gives the transport only the thread’s public text from real rows, never private, foreign or sibling text', async () => {
    const tenant = await orderTenant(db);
    const other = await orderTenant(db);
    const conversationId = await seedConversation(tenant, 'c-1');
    const siblingId = await seedConversation(tenant, 'c-2');
    const foreignId = await seedConversation(other, 'c-3');
    await addMessage(tenant, conversationId, 'TEST-ONLY public question');
    await addMessage(tenant, conversationId, 'TEST-ONLY PRIVATE NOTE', {
      origin: 'seller',
      isPrivate: true,
    });
    await addMessage(tenant, siblingId, 'TEST-ONLY SIBLING THREAD');
    await addMessage(other, foreignId, 'TEST-ONLY FOREIGN WORKSPACE');
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY reply' })
    );
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, conversationId),
      { method: 'POST' }
    );
    expect(response.status).toBe(200);
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.request.turns).toEqual([
      { role: 'customer', text: 'TEST-ONLY public question' },
    ]);
    const serialized = transport.calls[0]!.snapshot;
    for (const forbidden of [
      'PRIVATE NOTE',
      'SIBLING THREAD',
      'FOREIGN WORKSPACE',
      tenant.workspaceId,
      conversationId,
      tenant.channelId,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('answers 404 for another workspace’s conversation and never calls the transport', async () => {
    const tenant = await orderTenant(db);
    const other = await orderTenant(db);
    const foreignId = await seedConversation(other, 'c-3');
    await addMessage(other, foreignId, 'TEST-ONLY FOREIGN WORKSPACE');
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, foreignId),
      { method: 'POST' }
    );
    expect(response.status).toBe(404);
    expect(transport.calls).toHaveLength(0);
  });

  it('answers 422 and never calls the transport for a thread with nothing readable', async () => {
    const tenant = await orderTenant(db);
    const conversationId = await seedConversation(tenant, 'c-1');
    await addMessage(tenant, conversationId, 'TEST-ONLY PRIVATE NOTE', {
      origin: 'seller',
      isPrivate: true,
    });
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, conversationId),
      { method: 'POST' }
    );
    expect(response.status).toBe(422);
    expect(transport.calls).toHaveLength(0);
  });

  it('prices a draft from the real catalog, free stock only, not executable, and writes nothing', async () => {
    const tenant = await orderTenant(db, 10);
    await db
      .update(productVariants)
      .set({ reserved: 3 })
      .where(eq(productVariants.id, tenant.variantId));
    const conversationId = await seedConversation(tenant, 'c-1');
    await addMessage(tenant, conversationId, 'TEST-ONLY I want two kurtas');
    const before = await writeSurface(tenant);
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId: tenant.variantId, quantity: 2 }] })
    );
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, conversationId),
      { method: 'POST' }
    );
    const body = (await response.json()) as {
      draftOnly: boolean;
      proposal: { kind: string; executable: boolean; lines: Record<string, unknown>[] };
    };
    expect(response.status).toBe(200);
    expect(body.draftOnly).toBe(true);
    expect(body.proposal).toMatchObject({ kind: 'draft_order', executable: false });
    expect(body.proposal.lines[0]).toMatchObject({
      variantId: tenant.variantId,
      quantity: 2,
      unitPriceMinor: 10_000,
      availableQuantity: 7,
    });
    expect(await writeSurface(tenant)).toEqual(before);
  });

  it('hands off when the request exceeds free stock, and writes nothing', async () => {
    const tenant = await orderTenant(db, 10);
    await db
      .update(productVariants)
      .set({ reserved: 9 })
      .where(eq(productVariants.id, tenant.variantId));
    const conversationId = await seedConversation(tenant, 'c-1');
    await addMessage(tenant, conversationId, 'TEST-ONLY I want five');
    const before = await writeSurface(tenant);
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId: tenant.variantId, quantity: 5 }] })
    );
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, conversationId),
      { method: 'POST' }
    );
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text).proposal).toMatchObject({ kind: 'handoff', cause: 'item_unavailable' });
    expect(text).not.toContain('executable');
    expect(await writeSurface(tenant)).toEqual(before);
  });

  it('hands off for another workspace’s variant, which the real resolver never returns', async () => {
    const tenant = await orderTenant(db);
    const other = await orderTenant(db);
    const conversationId = await seedConversation(tenant, 'c-1');
    await addMessage(tenant, conversationId, 'TEST-ONLY hello');
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId: other.variantId, quantity: 1 }] })
    );
    const response = await buildApp(tenant, transport).request(
      pathFor(tenant.workspaceId, conversationId),
      { method: 'POST' }
    );
    expect((await response.json()).proposal).toMatchObject({
      kind: 'handoff',
      cause: 'item_unavailable',
    });
  });

  it('leaves messages, orders and stock untouched for a reply and for a refusal', async () => {
    const tenant = await orderTenant(db);
    const conversationId = await seedConversation(tenant, 'c-1');
    await addMessage(tenant, conversationId, 'TEST-ONLY hello');
    const before = await writeSurface(tenant);
    for (const answer of [
      proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY reply' }),
      { outcome: 'refused' },
    ]) {
      const transport = createSyntheticTransport(() => answer);
      const response = await buildApp(tenant, transport).request(
        pathFor(tenant.workspaceId, conversationId),
        { method: 'POST' }
      );
      expect(response.status).toBe(200);
    }
    expect(await writeSurface(tenant)).toEqual(before);
  });
});
