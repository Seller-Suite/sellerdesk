import { randomUUID } from 'node:crypto';
import {
  inboxLinkedCustomerResponseSchema,
  permissionsForRole,
  WorkspaceRole,
} from '@repo/contracts';
import {
  customers,
  inboxContacts,
  inboxConversations,
  sessions,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';

import { createInboxLinkedCustomerRoutes } from '../../src/modules/inbox/customerPanel/routes';
import { readLinkedCustomer } from '../../src/modules/inbox/customerPanel/readLinkedCustomer';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createOrder, orderTenant } from '../utils/orderFixtures';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('linked customer summary: actual synthetic PostgreSQL and Hono', () => {
  let test: TestDatabase;
  let db: Database;
  let seller: Awaited<ReturnType<typeof inboxTenant>>;
  let foreign: Awaited<ReturnType<typeof inboxTenant>>;
  let customerId: string;
  let contactId: string;
  let conversationId: string;
  let foreignCustomerId: string;
  let sessionId: string;
  const token = 'fixture-only-linked-customer-session';

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    seller = await inboxTenant(db);
    foreign = await inboxTenant(db);
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: seller.workspaceId,
        displayName: 'TEST-ONLY linked customer',
        phoneE164: '+12025550142',
        email: 'private@example.test',
        locationLabel: 'Private fixture location',
      })
      .returning();
    customerId = customer!.id;
    const [other] = await db
      .insert(customers)
      .values({ workspaceId: foreign.workspaceId, displayName: 'TEST-ONLY foreign customer' })
      .returning();
    foreignCustomerId = other!.id;
    const [contact] = await db
      .insert(inboxContacts)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        identityRef: 'TEST-ONLY identity',
        customerId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: seller.memberId,
        customerLinkedAt: new Date(),
      })
      .returning();
    contactId = contact!.id;
    const [conversation] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        contactId,
        sortAt: new Date(),
      })
      .returning();
    conversationId = conversation!.id;
    const [session] = await db
      .insert(sessions)
      .values({ userId: seller.userId, token, expiresAt: new Date(Date.now() + 60_000) })
      .returning();
    sessionId = session!.id;
  });
  function request({
    claims = {},
    query = '',
    auth = true,
    rotate = false,
    mutate,
  }: {
    claims?: Record<string, unknown>;
    query?: string;
    auth?: boolean;
    rotate?: boolean;
    mutate?: () => Promise<unknown>;
  } = {}) {
    let reads = 0;
    const app = createInboxLinkedCustomerRoutes({
      getSessionUser: async () =>
        auth ? { id: seller.userId, name: 'TEST ONLY', role: 'user' } : null,
      findMembership: createWorkspacesDependencies(db, async () => null).findMembership,
      getSession: async () => ({
        user: { id: seller.userId, name: 'TEST ONLY', role: 'user', emailVerified: true },
        session: {
          id: rotate && ++reads > 1 ? randomUUID() : sessionId,
          userId: seller.userId,
          token,
        },
      }),
      readSummary: async (request) => {
        const result = await readLinkedCustomer(db, request);
        await mutate?.();
        return result;
      },
    });
    return app.request(
      `/api/workspaces/${seller.workspaceId}/inbox/conversations/${conversationId}/linked-customer${query}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedUserId: seller.userId,
          expectedMemberId: seller.memberId,
          expectedSessionId: sessionId,
          expectedCustomerId: customerId,
          ...claims,
        }),
      }
    );
  }

  it('returns only bounded masked linked projection, no writes', async () => {
    const extended = await orderTenant(db, 10, seller);
    const seeded = await createOrder(db, { ...extended, customerId });
    const before = await db.select().from(customers);
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const raw = await response.text();
    const result = inboxLinkedCustomerResponseSchema.parse(JSON.parse(raw));
    expect(result).toMatchObject({
      workspaceId: seller.workspaceId,
      userId: seller.userId,
      memberId: seller.memberId,
      sessionId,
      conversationId,
      customer: {
        customerId,
        displayName: 'TEST-ONLY linked customer',
        phoneLast4: '0142',
        channels: ['whatsapp'],
      },
    });
    expect(raw).not.toContain('+12025550142');
    expect(raw).not.toContain('private@example.test');
    expect(raw).not.toContain('Private fixture location');
    expect(raw).not.toContain(token);
    expect(result.customer.orders).toMatchObject({
      totalOrders: 1,
      totalSpentMinor: seeded.order.totalMinor,
      currency: 'INR',
      recent: [
        {
          orderId: seeded.order.id,
          orderNumber: seeded.order.orderNumber,
          totalMinor: seeded.order.totalMinor,
        },
      ],
    });
    expect(await db.select().from(customers)).toEqual(before);
  });
  it('refuses arbitrary, cross-tenant or stale expected customer ids equally', async () => {
    for (const expectedCustomerId of [foreignCustomerId, randomUUID()]) {
      const response = await request({ claims: { expectedCustomerId } });
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).not.toContain('TEST-ONLY');
    }
    const [replacement] = await db
      .insert(customers)
      .values({ workspaceId: seller.workspaceId, displayName: 'TEST-ONLY replacement' })
      .returning();
    await db
      .update(inboxContacts)
      .set({ customerId: replacement!.id })
      .where(eq(inboxContacts.id, contactId));
    expect((await request()).status).toBe(404);
  });
  it('refuses erased customer and missing link', async () => {
    await db.update(customers).set({ erasedAt: new Date() }).where(eq(customers.id, customerId));
    expect((await request()).status).toBe(404);
    await db
      .update(inboxContacts)
      .set({
        customerId: null,
        customerLinkMethod: null,
        customerLinkedByMemberId: null,
        customerLinkedAt: null,
      })
      .where(eq(inboxContacts.id, contactId));
    expect((await request()).status).toBe(404);
    // Missing existing link must not be mistaken for an active customer.
    expect((await request({ claims: { expectedCustomerId: randomUUID() } })).status).toBe(404);
  });
  it('refuses a narrowed or tampered grant claim before projection', async () => {
    const grants = permissionsForRole(WorkspaceRole.AGENT);
    await expect(
      readLinkedCustomer(db, {
        ...seller,
        conversationId,
        customerId,
        sessionId,
        sessionToken: token,
        permissions: grants.filter((g) => g !== 'orders.read'),
      })
    ).rejects.toThrow('forbidden');
  });
  it('refuses replaced same-user session and expired stored session', async () => {
    expect((await request({ rotate: true })).status).toBe(401);
    await db
      .update(sessions)
      .set({ expiresAt: new Date(0) })
      .where(eq(sessions.id, sessionId));
    expect((await request()).status).toBe(401);
  });
  it('refuses membership retirement after summary and changed grants', async () => {
    expect(
      (
        await request({
          mutate: () =>
            db
              .update(workspaceMembers)
              .set({ role: WorkspaceRole.ADMIN })
              .where(eq(workspaceMembers.id, seller.memberId)),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request({
          mutate: () =>
            db
              .update(workspaceMembers)
              .set({ removedAt: new Date() })
              .where(eq(workspaceMembers.id, seller.memberId)),
        })
      ).status
    ).toBe(404);
  });
  it('refuses unauthenticated, malformed and foreign claims with private cache policy', async () => {
    for (const [response, status] of [
      [await request({ auth: false }), 401],
      [await request({ claims: { extra: true } }), 422],
      [await request({ claims: { expectedMemberId: foreign.memberId } }), 404],
      [await request({ query: '?customer=private' }), 400],
    ] as const) {
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  });
});
