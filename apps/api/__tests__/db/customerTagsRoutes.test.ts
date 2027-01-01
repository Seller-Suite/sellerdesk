import {
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  CUSTOMER_TAG_PAGE_SIZE,
  customerTagMutationSchema,
  customerTagPageSchema,
  workspaceTagPageSchema,
  WorkspaceRole,
} from '@repo/contracts';
import { customers, customerTags, tags, workspaceMembers, type Database } from '@repo/database';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createCustomerTagsRoutes } from '../../src/modules/customerTags/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import type { SessionUserReader, WorkspaceMembershipFinder } from '../../src/middleware/types';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Only synthetic account identity stands in for Better Auth; the actual DB lookup and routes are used. */
const readSession: SessionUserReader = async (headers) => {
  const id = headers.get('x-test-user');
  return id ? { id, name: 'TEST-ONLY actor', role: 'user' } : null;
};

describe('staged customer tag flow through real routes and Postgres', () => {
  let test: TestDatabase;
  let db: Database;
  let actor: CatalogActor;
  let customerId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    actor = await catalogTenant(db, WorkspaceRole.AGENT);
    customerId = await seedCustomer(actor.workspaceId);
  });

  /** A named synthetic customer; no real contact details or provider link. */
  async function seedCustomer(workspaceId: string) {
    const [customer] = await db
      .insert(customers)
      .values({ workspaceId, displayName: 'TEST-ONLY customer' })
      .returning();
    return customer!.id;
  }
  /** Build one disposable app only; production mount and gate remain untouched. */
  function app(
    writesEnabled = true,
    membership?: WorkspaceMembershipFinder,
    session = readSession
  ) {
    const { findMembership } = createWorkspacesDependencies(db, session);
    return new Hono().route(
      '/',
      createCustomerTagsRoutes({
        db,
        getSessionUser: session,
        findMembership: membership ?? findMembership,
        writesEnabled,
      })
    );
  }
  /** Actor attestation headers are bound to server-authenticated membership, never authority sources. */
  function headers(side: CatalogActor, authenticated = true) {
    return {
      ...(authenticated ? { 'x-test-user': side.userId } : {}),
      [CUSTOMER_TAG_MEMBER_HEADER]: side.memberId,
      [CUSTOMER_TAG_USER_HEADER]: side.userId,
      'content-type': 'application/json',
    };
  }
  /** Documented workspace and customer-relative tag routes. */
  const prefix = (workspaceId: string) => `/api/workspaces/${workspaceId}/inbox`;
  const customerPath = (workspaceId: string, id: string) =>
    `${prefix(workspaceId)}/customers/${id}/tags`;
  /** Exact request body and caller; optional overrides test spoofed scope only. */
  function requestAdd(
    api: ReturnType<typeof app>,
    side: CatalogActor,
    id: string,
    version: number,
    tag: { kind: 'existing'; tagId: string } | { kind: 'name'; name: string }
  ) {
    return api.request(customerPath(side.workspaceId, id), {
      method: 'POST',
      headers: headers(side),
      body: JSON.stringify({ expectedCustomerVersion: version, tag }),
    });
  }
  /** Read current persisted version directly so assertions are independent of response claims. */
  async function version(id: string) {
    const [row] = await db
      .select({ version: customers.version })
      .from(customers)
      .where(eq(customers.id, id));
    return row!.version;
  }

  it('adds canonical names, reuses one workspace tag and removes only one customer association', async () => {
    const api = app();
    const secondCustomer = await seedCustomer(actor.workspaceId);
    const add = await requestAdd(api, actor, customerId, 1, { kind: 'name', name: '  ＶＩＰ  ' });
    expect(add.status).toBe(200);
    expect(add.headers.get('cache-control')).toBe('private, no-store');
    const added = customerTagMutationSchema.parse(await add.json());
    expect(added).toMatchObject({
      actor: { workspaceId: actor.workspaceId, memberId: actor.memberId, userId: actor.userId },
      customerId,
      customerVersion: 2,
      tag: { name: 'ＶＩＰ' },
      state: 'linked',
      changed: true,
    });
    expect(await version(customerId)).toBe(2);
    const stored = await db.select().from(tags);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: added.tag.id, nameKey: 'vip', name: 'ＶＩＰ' });
    const reused = await requestAdd(api, actor, secondCustomer, 1, { kind: 'name', name: 'vip' });
    expect(reused.status).toBe(200);
    expect(customerTagMutationSchema.parse(await reused.json()).tag).toEqual(added.tag);
    expect(await db.select().from(tags)).toHaveLength(1);
    expect(await db.select().from(customerTags)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspaceId: actor.workspaceId,
          customerId,
          tagId: added.tag.id,
          createdByMemberId: actor.memberId,
        }),
        expect.objectContaining({ customerId: secondCustomer, tagId: added.tag.id }),
      ])
    );
    const stale = await requestAdd(api, actor, customerId, 1, {
      kind: 'name',
      name: 'must not create',
    });
    expect(stale.status).toBe(409);
    expect(await db.select().from(tags)).toHaveLength(1);

    const removed = await api.request(
      `${customerPath(actor.workspaceId, customerId)}/${added.tag.id}`,
      {
        method: 'DELETE',
        headers: headers(actor),
        body: JSON.stringify({ expectedCustomerVersion: 2 }),
      }
    );
    expect(removed.status).toBe(200);
    expect(customerTagMutationSchema.parse(await removed.json())).toMatchObject({
      customerVersion: 3,
      state: 'unlinked',
      changed: true,
    });
    expect(await db.select().from(tags)).toHaveLength(1);
    const remainingLinks = await db.select().from(customerTags);
    expect(remainingLinks).toHaveLength(1);
    expect(remainingLinks[0]?.customerId).toBe(secondCustomer);
    const first = await api.request(customerPath(actor.workspaceId, customerId), {
      headers: headers(actor),
    });
    expect(customerTagPageSchema.parse(await first.json())).toMatchObject({
      customerId,
      customerVersion: 3,
      items: [],
      nextCursor: null,
    });
    const second = await api.request(customerPath(actor.workspaceId, secondCustomer), {
      headers: headers(actor),
    });
    expect(customerTagPageSchema.parse(await second.json())).toMatchObject({
      customerId: secondCustomer,
      customerVersion: 2,
      items: [added.tag],
    });
  });

  it('concurrent normalized name creation across two customers reuses one durable workspace tag', async () => {
    const api = app();
    const secondCustomer = await seedCustomer(actor.workspaceId);
    const results = await Promise.all([
      requestAdd(api, actor, customerId, 1, { kind: 'name', name: 'ＶＩＰ' }),
      requestAdd(api, actor, secondCustomer, 1, { kind: 'name', name: 'vip' }),
    ]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    const receipts = await Promise.all(
      results.map(async (response) => customerTagMutationSchema.parse(await response.json()))
    );
    expect(receipts[0]!.tag).toEqual(receipts[1]!.tag);
    expect(receipts.every((receipt) => receipt.changed && receipt.customerVersion === 2)).toBe(
      true
    );
    expect(await db.select().from(tags)).toHaveLength(1);
    expect(await db.select().from(customerTags)).toHaveLength(2);
  });

  it('serializes concurrent customer edits and never treats a stale replay as a receipt', async () => {
    const api = app();
    const [first, second] = await Promise.all([
      requestAdd(api, actor, customerId, 1, { kind: 'name', name: 'First' }),
      requestAdd(api, actor, customerId, 1, { kind: 'name', name: 'Second' }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const success = customerTagMutationSchema.parse(
      await (first.status === 200 ? first : second).json()
    );
    expect(await db.select().from(tags)).toHaveLength(1);
    expect(await db.select().from(customerTags)).toHaveLength(1);
    expect(await version(customerId)).toBe(2);
    expect(
      (await requestAdd(api, actor, customerId, 1, { kind: 'existing', tagId: success.tag.id }))
        .status
    ).toBe(409);
    const currentNoop = await requestAdd(api, actor, customerId, 2, {
      kind: 'existing',
      tagId: success.tag.id,
    });
    expect(customerTagMutationSchema.parse(await currentNoop.json())).toMatchObject({
      changed: false,
      customerVersion: 2,
      state: 'linked',
    });
    expect(await version(customerId)).toBe(2);
  });

  it('refuses disabled writes, forged actor, cross-tenant ids, erased customers and removed membership', async () => {
    const api = app();
    const other = await catalogTenant(db, WorkspaceRole.ADMIN);
    const otherCustomer = await seedCustomer(other.workspaceId);
    const [foreignTag] = await db
      .insert(tags)
      .values({ workspaceId: other.workspaceId, name: 'FOREIGN', nameKey: 'foreign' })
      .returning();
    expect(
      (await requestAdd(app(false), actor, customerId, 1, { kind: 'name', name: 'Disabled' }))
        .status
    ).toBe(503);
    const unauth = await api.request(customerPath(actor.workspaceId, customerId), {
      headers: headers(actor, false),
    });
    expect(unauth.status).toBe(401);
    const wrong = await api.request(customerPath(actor.workspaceId, customerId), {
      headers: { ...headers(actor), [CUSTOMER_TAG_USER_HEADER]: other.userId },
    });
    expect(wrong.status).toBe(404);
    expect(await wrong.text()).not.toContain('FOREIGN');
    expect(
      (await requestAdd(api, actor, otherCustomer, 1, { kind: 'name', name: 'wrong customer' }))
        .status
    ).toBe(404);
    expect(
      (await requestAdd(api, actor, customerId, 1, { kind: 'existing', tagId: foreignTag!.id }))
        .status
    ).toBe(404);
    await db.update(customers).set({ erasedAt: new Date() }).where(eq(customers.id, customerId));
    expect(
      (await requestAdd(api, actor, customerId, 1, { kind: 'name', name: 'erased' })).status
    ).toBe(404);
    await db.update(customers).set({ erasedAt: null }).where(eq(customers.id, customerId));
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, actor.memberId));
    const stale = app(true, async () => ({ memberId: actor.memberId, role: WorkspaceRole.AGENT }));
    expect(
      (await requestAdd(stale, actor, customerId, 1, { kind: 'name', name: 'removed' })).status
    ).toBe(403);
    expect(await db.select().from(tags)).toHaveLength(1);
    expect(await db.select().from(customerTags)).toHaveLength(0);
    expect(await version(customerId)).toBe(1);
  });

  it('paginates workspace and assigned tags with actor/customer/revision-bound cursors', async () => {
    const api = app();
    const rows = await db
      .insert(tags)
      .values(
        Array.from({ length: CUSTOMER_TAG_PAGE_SIZE + 1 }, (_, i) => ({
          workspaceId: actor.workspaceId,
          name: `TEST-ONLY tag ${i}`,
          nameKey: `test-only tag ${i}`,
        }))
      )
      .returning();
    await db.insert(customerTags).values(
      rows.map((tag) => ({
        workspaceId: actor.workspaceId,
        customerId,
        tagId: tag.id,
        createdByMemberId: actor.memberId,
      }))
    );
    const assigned = await api.request(customerPath(actor.workspaceId, customerId), {
      headers: headers(actor),
    });
    const page = customerTagPageSchema.parse(await assigned.json());
    expect(page.items).toHaveLength(CUSTOMER_TAG_PAGE_SIZE);
    expect(page.nextCursor).toBeTruthy();
    expect(Buffer.from(page.nextCursor!, 'base64url').toString('utf8')).not.toContain(
      'TEST-ONLY tag'
    );
    const rest = await api.request(
      `${customerPath(actor.workspaceId, customerId)}?cursor=${page.nextCursor}`,
      { headers: headers(actor) }
    );
    const last = customerTagPageSchema.parse(await rest.json());
    expect(last.items).toHaveLength(1);
    expect(last.nextCursor).toBeNull();
    expect(new Set([...page.items, ...last.items].map((item) => item.id)).size).toBe(rows.length);
    const suggestions = await api.request(`${prefix(actor.workspaceId)}/customer-tags`, {
      headers: headers(actor),
    });
    const workspace = workspaceTagPageSchema.parse(await suggestions.json());
    expect(workspace.items).toHaveLength(CUSTOMER_TAG_PAGE_SIZE);
    const more = await api.request(
      `${prefix(actor.workspaceId)}/customer-tags?cursor=${workspace.nextCursor}`,
      { headers: headers(actor) }
    );
    expect(workspaceTagPageSchema.parse(await more.json()).items).toHaveLength(1);
    const other = await addCatalogMember(db, actor.workspaceId, WorkspaceRole.AGENT);
    expect(
      (
        await api.request(
          `${customerPath(actor.workspaceId, customerId)}?cursor=${page.nextCursor}`,
          { headers: headers(other) }
        )
      ).status
    ).toBe(422);
    const otherCustomer = await seedCustomer(actor.workspaceId);
    expect(
      (
        await api.request(
          `${customerPath(actor.workspaceId, otherCustomer)}?cursor=${page.nextCursor}`,
          { headers: headers(actor) }
        )
      ).status
    ).toBe(422);
    expect(
      (await requestAdd(api, actor, customerId, 1, { kind: 'name', name: 'Another' })).status
    ).toBe(200);
    expect(
      (
        await api.request(
          `${customerPath(actor.workspaceId, customerId)}?cursor=${page.nextCursor}`,
          { headers: headers(actor) }
        )
      ).status
    ).toBe(409);
  });

  it('retires private reads and refuses writes when the original request session ends', async () => {
    let calls = 0;
    const expire: SessionUserReader = async (h) => (++calls === 1 ? readSession(h) : null);
    const api = app(true, undefined, expire);
    const read = await api.request(customerPath(actor.workspaceId, customerId), {
      headers: headers(actor),
    });
    expect(read.status).toBe(401);
    expect(read.headers.get('cache-control')).toBe('private, no-store');
    expect(await read.text()).not.toContain(customerId);
    calls = 0;
    expect(
      (
        await requestAdd(app(true, undefined, expire), actor, customerId, 1, {
          kind: 'name',
          name: 'No write',
        })
      ).status
    ).toBe(401);
    expect(
      await db.select().from(tags).where(eq(tags.workspaceId, actor.workspaceId))
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(customerTags)
        .where(
          and(
            eq(customerTags.workspaceId, actor.workspaceId),
            eq(customerTags.customerId, customerId)
          )
        )
    ).toHaveLength(0);
  });
});
