import { randomUUID } from 'node:crypto';

import { CUSTOMER_NOTES_PAGE_SIZE, WorkspaceRole, permissionsForRole } from '@repo/contracts';
import { customers, customerNotes, workspaceMembers, type Database } from '@repo/database';
import { asc, eq } from 'drizzle-orm';

// Test-only direct SDK wrapper: importing the existing client package index would create a workspace cycle.
import {
  createCustomerNotesClient,
  readCustomerNotes as readViaSdk,
} from '../../../../packages/api-client/src/customerNotes';
import { createCustomerNotesRoutes } from '../../src/modules/customerNotes/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  readCustomerNotes,
  verifyCustomerNotesScope,
} from '../../src/modules/customerNotes/readCustomerNotes';
import type { ReadCustomerNotesRequest } from '../../src/modules/customerNotes/types';
import { addCatalogMember, catalogTenant } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const stamp = new Date('2027-01-01T00:00:00.000Z');

describe('staged read-only customer notes with real PostgreSQL', () => {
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

  async function fixture() {
    const actor = await catalogTenant(db, WorkspaceRole.ADMIN);
    const author = await addCatalogMember(db, actor.workspaceId, WorkspaceRole.AGENT);
    const rival = await catalogTenant(db, WorkspaceRole.ADMIN);
    const [customer] = await db
      .insert(customers)
      .values({ workspaceId: actor.workspaceId, displayName: 'TEST-ONLY own' })
      .returning();
    const [other] = await db
      .insert(customers)
      .values({ workspaceId: rival.workspaceId, displayName: 'TEST-ONLY rival' })
      .returning();
    const [sibling] = await db
      .insert(customers)
      .values({ workspaceId: actor.workspaceId, displayName: 'TEST-ONLY sibling' })
      .returning();
    const rows = Array.from({ length: CUSTOMER_NOTES_PAGE_SIZE + 3 }, (_, index) => ({
      id: randomUUID(),
      workspaceId: actor.workspaceId,
      customerId: customer!.id,
      authorMemberId: author.memberId,
      body: 'TEST-ONLY note ' + index,
      createdAt: stamp,
      updatedAt: stamp,
    }));
    await db.insert(customerNotes).values([
      ...rows,
      {
        workspaceId: rival.workspaceId,
        customerId: other!.id,
        authorMemberId: rival.memberId,
        body: 'TEST-ONLY rival secret',
      },
      {
        workspaceId: actor.workspaceId,
        customerId: sibling!.id,
        authorMemberId: author.memberId,
        body: 'TEST-ONLY sibling secret',
      },
    ]);
    await db
      .update(workspaceMembers)
      .set({ removedAt: stamp })
      .where(eq(workspaceMembers.id, author.memberId));
    const request: ReadCustomerNotesRequest = {
      ...actor,
      customerId: customer!.id,
      role: WorkspaceRole.ADMIN,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
      body: { expectedMemberId: actor.memberId, expectedUserId: actor.userId },
    };
    return { actor, author, rival, rows, request, other: other!.id, sibling: sibling!.id };
  }

  it('reads tied timestamps by stable descending id, scopes cursor and omits historical author identity', async () => {
    const { request, rows, author, sibling } = await fixture();
    const before = await db.select().from(customerNotes).orderBy(asc(customerNotes.id));
    const first = await readCustomerNotes(db, request);
    expect(first.items).toHaveLength(CUSTOMER_NOTES_PAGE_SIZE);
    expect(first.nextCursor).not.toBeNull();
    const second = await readCustomerNotes(db, {
      ...request,
      body: { ...request.body, cursor: first.nextCursor! },
    });
    const sorted = [...rows].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    expect([...first.items, ...second.items].map((note) => note.id)).toEqual(
      sorted.map((note) => note.id)
    );
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect(JSON.stringify([first, second])).not.toContain(author.memberId);
    expect(JSON.stringify([first, second])).not.toContain('TEST-ONLY rival secret');
    expect(JSON.stringify([first, second])).not.toContain('TEST-ONLY sibling secret');
    await expect(
      readCustomerNotes(db, {
        ...request,
        customerId: sibling,
        body: { ...request.body, cursor: first.nextCursor! },
      })
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(await db.select().from(customerNotes).orderBy(asc(customerNotes.id))).toEqual(before);
  });

  it('refuses cross-tenant, mismatched user/member, erased customer, role change and removed member', async () => {
    const { request, actor, rival, other } = await fixture();
    await expect(readCustomerNotes(db, { ...request, customerId: other })).rejects.toMatchObject({
      kind: 'not_found',
    });
    await expect(
      readCustomerNotes(db, {
        ...request,
        userId: rival.userId,
        body: { ...request.body, expectedUserId: rival.userId },
      })
    ).rejects.toMatchObject({ kind: 'workspace' });
    await expect(
      readCustomerNotes(db, {
        ...request,
        body: { ...request.body, expectedMemberId: rival.memberId },
      })
    ).rejects.toMatchObject({ kind: 'workspace' });
    await expect(readCustomerNotes(db, { ...request, permissions: [] })).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(verifyCustomerNotesScope(db, request)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, actor.memberId));
    await db.update(customers).set({ erasedAt: stamp }).where(eq(customers.id, request.customerId));
    await expect(readCustomerNotes(db, request)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(verifyCustomerNotesScope(db, request)).rejects.toMatchObject({
      kind: 'not_found',
    });
    await db
      .update(workspaceMembers)
      .set({ removedAt: stamp })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(readCustomerNotes(db, request)).rejects.toMatchObject({ kind: 'workspace' });
  });

  it('connects the real actor-bound HTTP route and SDK and refuses a page whose customer is erased during the read', async () => {
    const { request, actor } = await fixture();
    const dependencies = createWorkspacesDependencies(db, async (headers) => {
      return headers.get('cookie') === 'notes-test=' + actor.userId
        ? { id: actor.userId, role: 'user', name: 'TEST-ONLY Member' }
        : null;
    });
    let retire = false;
    const app = createCustomerNotesRoutes({
      getSessionUser: dependencies.getSessionUser,
      findMembership: dependencies.findMembership,
      readNotes: async (input) => {
        const page = await readCustomerNotes(db, input);
        // Deliberate test fixture change after a real private snapshot, before the route's fresh check.
        if (retire)
          await db
            .update(customers)
            .set({ erasedAt: stamp })
            .where(eq(customers.id, request.customerId));
        return page;
      },
      verifyScope: (scope) => verifyCustomerNotesScope(db, scope),
    });
    const exchanges: {
      cache: RequestCache;
      cacheControl: string | null;
      status: number;
      text?: string;
    }[] = [];
    const client = createCustomerNotesClient('http://customer-notes-acceptance.test', {
      auth: { usesBrowserCookies: false, getCookie: () => 'notes-test=' + actor.userId },
      fetch: async (input, init) => {
        const incoming = new Request(input, init);
        const response = await app.fetch(incoming);
        exchanges.push({
          cache: incoming.cache,
          cacheControl: response.headers.get('Cache-Control'),
          status: response.status,
          ...(response.ok ? {} : { text: await response.clone().text() }),
        });
        return response;
      },
    });
    const attempt = Object.freeze({
      client,
      workspaceId: actor.workspaceId,
      customerId: request.customerId,
      memberId: actor.memberId,
      userId: actor.userId,
      sessionId: 'TEST-ONLY session',
    });
    const first = await readViaSdk(client, attempt, () => true);
    expect(first.items).toHaveLength(CUSTOMER_NOTES_PAGE_SIZE);
    expect(exchanges[0]).toEqual({
      cache: 'no-store',
      cacheControl: 'private, no-store',
      status: 200,
    });
    retire = true;
    await expect(
      readViaSdk(client, attempt, () => true, { cursor: first.nextCursor! })
    ).rejects.toMatchObject({ status: 404 });
    expect(exchanges[1]).toMatchObject({
      cache: 'no-store',
      cacheControl: 'private, no-store',
      status: 404,
    });
    expect(exchanges[1]?.text).not.toContain('TEST-ONLY');
  });
});
