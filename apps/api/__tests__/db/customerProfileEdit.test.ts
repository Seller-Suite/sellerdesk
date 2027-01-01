import { CUSTOMER_PROFILE_VERSION_CONFLICT, type CustomerProfileEditPatch } from '@repo/contracts';
import {
  customers,
  inboxContacts,
  inboxConversations,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import {
  createCustomerProfileEditClient,
  saveCustomerProfileEdit,
  type CustomerProfileEditAttempt,
} from '../../../../packages/api-client/src/customerProfileEdit';
import { createApp } from '../../src/app';
import {
  readCustomerProfile,
  updateCustomerProfile,
} from '../../src/modules/customers/customerProfileEdit';
import { createCustomerProfileEditRoutes } from '../../src/modules/customers/customerProfileEditRoutes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const BASE = 'http://customer-profile-acceptance.test';
const SESSION = 'TEST-ONLY session';
const INITIAL = 'TEST-ONLY old customer';
const NEW_NAME = 'TEST-ONLY Élodie';
type Tenant = Awaited<ReturnType<typeof inboxTenant>>;

describe('staged existing customer profile edit (disposable real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let seller: Tenant;
  let rival: Tenant;
  let customerId: string;
  let linkedId: string;
  let otherId: string;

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
    rival = await inboxTenant(db);
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: seller.workspaceId,
        displayName: INITIAL,
        phoneE164: '+12025550142',
        email: 'private@example.test',
        locationLabel: 'Original location',
      })
      .returning();
    customerId = customer!.id;
    const [other] = await db
      .insert(customers)
      .values({
        workspaceId: rival.workspaceId,
        displayName: 'TEST-ONLY foreign customer',
      })
      .returning();
    otherId = other!.id;
    const [contact] = await db
      .insert(inboxContacts)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        identityRef: 'TEST-ONLY identity',
        displayName: 'Contact Name',
        handle: 'testhandle',
        phoneE164: '+12025550999',
        customerId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: seller.memberId,
        customerLinkedAt: new Date(),
      })
      .returning();
    const [linked] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        contactId: contact!.id,
        sortAt: new Date('2026-12-30T10:00:00Z'),
        lastMessagePreview: 'Last preview',
        searchText: 'contact name testhandle 12025550999 test-only old customer last preview',
      })
      .returning();
    linkedId = linked!.id;
    const [foreignContact] = await db
      .insert(inboxContacts)
      .values({
        workspaceId: rival.workspaceId,
        channelId: rival.channelId,
        identityRef: 'TEST-ONLY foreign identity',
        customerId: otherId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: rival.memberId,
        customerLinkedAt: new Date(),
      })
      .returning();
    await db.insert(inboxConversations).values({
      workspaceId: rival.workspaceId,
      channelId: rival.channelId,
      contactId: foreignContact!.id,
      sortAt: new Date('2026-12-30T10:00:00Z'),
      searchText: 'foreign projection',
    });
  });

  /** This staged mount exists only in the synthetic test app; normal production createApp is unchanged. */
  function app(enabled: boolean, actor: Tenant | null = seller) {
    const dependencies = createWorkspacesDependencies(db, async () =>
      actor ? { id: actor.userId, name: 'TEST-ONLY user', role: 'user' } : null
    );
    const server = new Hono().route(
      '/',
      createCustomerProfileEditRoutes({
        ...dependencies,
        writesEnabled: enabled,
        readProfile: (command) => readCustomerProfile(db, command),
        updateProfile: (command) => updateCustomerProfile(db, command),
      })
    );
    const requests: {
      path: string;
      method: string;
      cache: RequestCache;
      status: number;
      noStore: string | null;
      body: unknown;
    }[] = [];
    const client = createCustomerProfileEditClient(BASE, {
      fetch: async (input, init) => {
        const req = new Request(input, init);
        const body = await req.clone().json();
        const response = await server.fetch(req);
        requests.push({
          path: new URL(req.url).pathname,
          method: req.method,
          cache: req.cache,
          status: response.status,
          noStore: response.headers.get('cache-control'),
          body,
        });
        return response;
      },
    });
    return {
      server,
      requests,
      save: (
        patch: CustomerProfileEditPatch,
        expectedVersion = 1,
        id = customerId,
        workspaceId = seller.workspaceId,
        memberId = seller.memberId
      ) => {
        const attempt: CustomerProfileEditAttempt = Object.freeze({
          client,
          workspaceId,
          customerId: id,
          memberId,
          userId: actor?.userId ?? seller.userId,
          sessionId: SESSION,
          expectedVersion,
        });
        return saveCustomerProfileEdit(client, attempt, patch, (current) => current === attempt);
      },
    };
  }

  /** Snapshots all affected identity/profile/search rows to check that refusals write nothing. */
  async function state() {
    return {
      customers: await db.select().from(customers).orderBy(asc(customers.id)),
      contacts: await db.select().from(inboxContacts).orderBy(asc(inboxContacts.id)),
      conversations: await db.select().from(inboxConversations).orderBy(asc(inboxConversations.id)),
    };
  }

  it('changes seller-owned name/location and refreshes only linked search projection without changing identities', async () => {
    const before = await state();
    const { save, requests } = app(true);
    const result = await save({ displayName: NEW_NAME, locationLabel: null });
    expect(result).toEqual({
      workspaceId: seller.workspaceId,
      customerId,
      memberId: seller.memberId,
      userId: seller.userId,
      displayName: NEW_NAME,
      locationLabel: null,
      version: 2,
    });
    expect(requests).toEqual([
      {
        path: `/api/workspaces/${seller.workspaceId}/inbox/customers/${customerId}`,
        method: 'PATCH',
        cache: 'no-store',
        status: 200,
        noStore: 'private, no-store',
        body: {
          expectedMemberId: seller.memberId,
          expectedUserId: seller.userId,
          expectedVersion: 1,
          displayName: NEW_NAME,
          locationLabel: null,
        },
      },
    ]);
    const after = await state();
    expect(after.contacts).toEqual(before.contacts);
    const old = before.customers.find((row) => row.id === customerId)!;
    const updated = after.customers.find((row) => row.id === customerId)!;
    expect(updated).toEqual({
      ...old,
      displayName: NEW_NAME,
      locationLabel: null,
      version: 2,
      updatedAt: updated.updatedAt,
    });
    expect(after.customers.find((row) => row.id === otherId)).toEqual(
      before.customers.find((row) => row.id === otherId)
    );
    const oldConv = before.conversations.find((row) => row.id === linkedId)!;
    const newConv = after.conversations.find((row) => row.id === linkedId)!;
    expect(newConv).toEqual({
      ...oldConv,
      version: oldConv.version + 1,
      updatedAt: newConv.updatedAt,
      searchText: 'contact name testhandle 12025550999 test-only elodie last preview',
    });
    expect(after.conversations.filter((row) => row.id !== linkedId)).toEqual(
      before.conversations.filter((row) => row.id !== linkedId)
    );
    expect(JSON.stringify(result)).not.toContain('private@example.test');
    expect(JSON.stringify(result)).not.toContain('+12025550142');

    const location = await save({ locationLabel: 'Current location' }, 2);
    expect(location).toMatchObject({ version: 3, locationLabel: 'Current location' });
    const afterLocation = await state();
    expect(afterLocation.conversations).toEqual(after.conversations);
    const unchanged = await save({ locationLabel: 'Current location' }, 3);
    expect(unchanged.version).toBe(3);
    expect(await state()).toEqual(afterLocation);
  });

  it('refreshes every existing linked conversation and retains the latest committed preview', async () => {
    const [contact] = await db
      .insert(inboxContacts)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        identityRef: 'TEST-ONLY second identity',
        customerId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: seller.memberId,
        customerLinkedAt: new Date(),
        displayName: 'Second Contact',
      })
      .returning();
    const [second] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: seller.workspaceId,
        channelId: seller.channelId,
        contactId: contact!.id,
        sortAt: new Date('2026-12-30T10:00:00Z'),
        searchText: 'second contact test-only old customer',
      })
      .returning();
    let pending!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // Hold the same conversation row lock used by message projection, then commit a fresh preview.
      await tx
        .select({ id: inboxConversations.id })
        .from(inboxConversations)
        .where(eq(inboxConversations.id, linkedId))
        .for('update');
      pending = app(true).save({ displayName: NEW_NAME });
      await tx
        .update(inboxConversations)
        .set({
          lastMessagePreview: 'Newest preview',
          searchText: 'contact name testhandle 12025550999 test-only old customer newest preview',
        })
        .where(eq(inboxConversations.id, linkedId));
    });
    await pending;
    const after = await state();
    expect(after.conversations.find((row) => row.id === linkedId)).toMatchObject({
      lastMessagePreview: 'Newest preview',
      searchText: 'contact name testhandle 12025550999 test-only elodie newest preview',
    });
    expect(after.conversations.find((row) => row.id === second!.id)).toMatchObject({
      searchText: 'second contact test-only elodie',
      version: second!.version + 1,
    });
  });

  it('permits only one competing version CAS and never replays a stale write', async () => {
    const { save } = app(true);
    const results = await Promise.allSettled([
      save({ displayName: 'First' }),
      save({ displayName: 'Second' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { status: 409, code: CUSTOMER_PROFILE_VERSION_CONFLICT },
    });
    const after = await state();
    expect(after.customers.find((row) => row.id === customerId)?.version).toBe(2);
    expect(after.conversations.find((row) => row.id === linkedId)?.version).toBe(2);
    await expect(save({ displayName: 'Stale' })).rejects.toMatchObject({ status: 409 });
    expect(await state()).toEqual(after);
  });

  it('refuses foreign, mismatched, anonymous, erased and removed actors and unapproved identity fields', async () => {
    const before = await state();
    const local = app(true);
    await expect(app(true, null).save({ displayName: NEW_NAME })).rejects.toMatchObject({
      status: 401,
    });
    await expect(app(true, rival).save({ displayName: NEW_NAME })).rejects.toMatchObject({
      status: 404,
    });
    await expect(local.save({ displayName: NEW_NAME }, 1, otherId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      local.save({ displayName: NEW_NAME }, 1, customerId, seller.workspaceId, rival.memberId)
    ).rejects.toMatchObject({ status: 404 });
    const wrong = await local.server.request(
      `/api/workspaces/${seller.workspaceId}/inbox/customers/${customerId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedMemberId: seller.memberId,
          expectedUserId: seller.userId,
          expectedVersion: 1,
          phoneE164: '+12025550199',
        }),
      }
    );
    expect(wrong.status).toBe(422);
    expect(wrong.headers.get('cache-control')).toBe('private, no-store');
    expect(await state()).toEqual(before);
    await db.update(customers).set({ erasedAt: new Date() }).where(eq(customers.id, customerId));
    const afterErasure = await state();
    await expect(local.save({ displayName: NEW_NAME })).rejects.toMatchObject({ status: 404 });
    expect(await state()).toEqual(afterErasure);
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, seller.memberId));
    await expect(local.save({ displayName: NEW_NAME })).rejects.toMatchObject({ status: 404 });
    expect(await state()).toEqual(afterErasure);
  });

  it('keeps ordinary composition unmounted and staged write gate closed by default', async () => {
    const before = await state();
    const normal = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
    });
    const unmounted = await normal.request(
      `/api/workspaces/${seller.workspaceId}/inbox/customers/${customerId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedMemberId: seller.memberId,
          expectedUserId: seller.userId,
          expectedVersion: 1,
          displayName: NEW_NAME,
        }),
      }
    );
    expect(unmounted.status).toBe(404);
    await expect(app(false).save({ displayName: NEW_NAME })).rejects.toMatchObject({ status: 503 });
    expect(await state()).toEqual(before);
  });
});
