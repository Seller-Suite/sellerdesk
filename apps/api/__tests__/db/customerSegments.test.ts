import { randomUUID } from 'node:crypto';

import {
  CUSTOMER_SEGMENT_PAGE_SIZE,
  CUSTOMER_SEGMENT_TAG_PAGE_SIZE,
  customerSegmentSearchResponseSchema,
  customerSegmentTagsResponseSchema,
  WorkspaceRole,
  WorkspaceStatus,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { createCustomerSegmentRoutes } from '../../src/modules/customerSegments/routes';
import {
  listCustomerSegmentTags,
  searchCustomerSegment,
} from '../../src/modules/customerSegments/segments';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { inboxTenant } from '../utils/inboxFixtures';
import { orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Lets one test simulate a role whose live permissions differ from what the middleware claimed.
const mockDeniedPermissions = new Set<string>();
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return {
    ...actual,
    roleHasPermission: (role: string, permission: string) =>
      !mockDeniedPermissions.has(permission) && actual.roleHasPermission(role, permission),
  };
});

const BASE = (workspaceId: string) => `/api/workspaces/${workspaceId}/customer-segments`;
const UNKNOWN_TAG_ID = '11111111-1111-4111-8111-111111111111';

describe('customer segmentation (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: Awaited<ReturnType<typeof inboxTenant>>;
  let vipTagId: string;
  let emptyTagId: string;
  let foreignTagId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });

  afterAll(async () => {
    await test?.dispose();
  });

  /** Inserts one tag in a workspace and returns its id. */
  async function addTag(workspaceId: string, name: string) {
    const [tag] = await db
      .insert(tags)
      .values({ workspaceId, name, nameKey: name.normalize('NFKC').toLowerCase() })
      .returning({ id: tags.id });
    return tag!.id;
  }

  /** Inserts a customer, optionally erased, and attaches the given tags. */
  async function addCustomer(
    workspaceId: string,
    displayName: string,
    tagIds: string[],
    extra: { phoneE164?: string; erased?: boolean } = {}
  ) {
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId,
        displayName,
        phoneE164: extra.phoneE164,
        erasedAt: extra.erased ? new Date() : null,
      })
      .returning({ id: customers.id });
    if (tagIds.length) {
      await db
        .insert(customerTags)
        .values(tagIds.map((tagId) => ({ workspaceId, customerId: customer!.id, tagId })));
    }
    return customer!.id;
  }

  beforeEach(async () => {
    mockDeniedPermissions.clear();
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await inboxTenant(db);
    vipTagId = await addTag(tenant.workspaceId, 'TEST-ONLY VIP');
    emptyTagId = await addTag(tenant.workspaceId, 'TEST-ONLY Empty');
    foreignTagId = await addTag(other.workspaceId, 'TEST-ONLY Foreign');
    await addCustomer(tenant.workspaceId, 'TEST-ONLY Alice', [vipTagId], {
      phoneE164: '+12025550100',
    });
    await addCustomer(tenant.workspaceId, 'TEST-ONLY Bob', [vipTagId]);
    await addCustomer(tenant.workspaceId, 'TEST-ONLY Erased', [vipTagId], { erased: true });
    await addCustomer(tenant.workspaceId, 'TEST-ONLY Untagged', []);
    await addCustomer(other.workspaceId, 'TEST-ONLY Foreign member', [foreignTagId]);
  });

  /** Builds the real HTTP entry; the membership finder can claim stale data to test the service recheck. */
  function app({
    memberId = tenant.memberId,
    sessionId = tenant.userId,
  }: { memberId?: string; sessionId?: string } = {}) {
    return createCustomerSegmentRoutes({
      getSessionUser: async () => ({ id: sessionId, name: 'TEST-ONLY User', role: 'user' }),
      findMembership: async (workspaceId) =>
        workspaceId === tenant.workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
      listTags: (request) => listCustomerSegmentTags(db, request),
      searchSegment: (request) => searchCustomerSegment(db, request),
    });
  }

  /** Sends one private POST read; ids, search text and cursors stay in the body. */
  function post(
    server: ReturnType<typeof app>,
    path: 'tags' | 'search',
    body: Record<string, unknown>,
    workspaceId = tenant.workspaceId
  ) {
    return server.request(`${BASE(workspaceId)}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMemberId: tenant.memberId, ...body }),
    });
  }

  describe('tags', () => {
    it('lists only this workspace tags with exact current-customer counts', async () => {
      const response = await post(app(), 'tags', {});
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const page = customerSegmentTagsResponseSchema.parse(await response.json());
      expect(page).toEqual({
        items: [
          { tagId: emptyTagId, name: 'TEST-ONLY Empty', customerCount: 0 },
          { tagId: vipTagId, name: 'TEST-ONLY VIP', customerCount: 2 },
        ],
        nextCursor: null,
      });
    });

    it('pages past one page of tags without gaps or repeats, including multi-code-point names', async () => {
      for (let index = 0; index < CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 5; index += 1) {
        await addTag(tenant.workspaceId, `TEST-ONLY 🏷️ ${String(index).padStart(3, '0')}`);
      }
      const server = app();
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = customerSegmentTagsResponseSchema.parse(
          await (await post(server, 'tags', cursor ? { cursor } : {})).json()
        );
        expect(page.items.length).toBeLessThanOrEqual(CUSTOMER_SEGMENT_TAG_PAGE_SIZE);
        seen.push(...page.items.map((item) => item.tagId));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(2);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength(CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 5 + 2);
      expect(seen).not.toContain(foreignTagId);
    });

    it('refuses a malformed or forged tag cursor', async () => {
      for (const cursor of ['a', 'AAAA', 'not*base64']) {
        expect((await post(app(), 'tags', { cursor })).status).toBe(422);
      }
    });
  });

  describe('segment search', () => {
    it('returns exactly the current members of the selected tag with an exact count', async () => {
      const response = await post(app(), 'search', { tagId: vipTagId });
      expect(response.status).toBe(200);
      const page = customerSegmentSearchResponseSchema.parse(await response.json());
      expect(page.tag).toEqual({ tagId: vipTagId, name: 'TEST-ONLY VIP' });
      expect(page.matchingCount).toBe(2);
      expect(page.items.map((item) => item.displayName)).toEqual([
        'TEST-ONLY Alice',
        'TEST-ONLY Bob',
      ]);
      expect(page.items[0]!.phoneLast4).toBe('0100');
      expect(page.nextCursor).toBeNull();
      const text = JSON.stringify(page);
      for (const hidden of ['+12025550100', '2025550100', 'Erased', 'Foreign', 'Untagged']) {
        expect(text).not.toContain(hidden);
      }
    });

    it('answers a tag with no customers with an exact zero and no items', async () => {
      const page = customerSegmentSearchResponseSchema.parse(
        await (await post(app(), 'search', { tagId: emptyTagId })).json()
      );
      expect(page).toMatchObject({ matchingCount: 0, items: [], nextCursor: null });
    });

    it('treats another workspace tag and an unknown tag identically as not found', async () => {
      expect((await post(app(), 'search', { tagId: foreignTagId })).status).toBe(404);
      expect((await post(app(), 'search', { tagId: UNKNOWN_TAG_ID })).status).toBe(404);
    });

    it('narrows by the explicit search with the count tied to the same filters', async () => {
      const server = app();
      for (const search of ['alice', '+1 (202) 555-0100', '0100']) {
        const page = customerSegmentSearchResponseSchema.parse(
          await (await post(server, 'search', { tagId: vipTagId, search })).json()
        );
        expect(page.matchingCount).toBe(1);
        expect(page.items.map((item) => item.displayName)).toEqual(['TEST-ONLY Alice']);
      }
      const none = customerSegmentSearchResponseSchema.parse(
        await (await post(server, 'search', { tagId: vipTagId, search: 'zzzzz' })).json()
      );
      expect(none).toMatchObject({ matchingCount: 0, items: [] });
    });

    it('keysets across pages with duplicate and multi-code-point names, binding the cursor to the tag', async () => {
      const names = [
        ...Array.from({ length: CUSTOMER_SEGMENT_PAGE_SIZE + 3 }, () => 'TEST-ONLY Twin'),
        'TEST-ONLY 😀😀😀',
        'TEST-ONLY 👩‍👩‍👧',
      ];
      const created: string[] = [];
      for (const name of names) {
        created.push(await addCustomer(tenant.workspaceId, name, [vipTagId]));
      }
      const server = app();
      const seen: string[] = [];
      let cursor: string | undefined;
      let firstCursor: string | null = null;
      let total = -1;
      do {
        const page = customerSegmentSearchResponseSchema.parse(
          await (
            await post(server, 'search', { tagId: vipTagId, ...(cursor ? { cursor } : {}) })
          ).json()
        );
        total = page.matchingCount;
        seen.push(...page.items.map((item) => item.customerId));
        firstCursor ??= page.nextCursor;
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(total).toBe(names.length + 2);
      expect(seen).toHaveLength(names.length + 2);
      expect(new Set(seen).size).toBe(seen.length);
      for (const id of created) expect(seen).toContain(id);
      expect(firstCursor).not.toBeNull();
      const replayed = await post(server, 'search', { tagId: emptyTagId, cursor: firstCursor! });
      expect(replayed.status).toBe(422);
      const changedSearch = await post(server, 'search', {
        tagId: vipTagId,
        search: 'Twin',
        cursor: firstCursor!,
      });
      expect(changedSearch.status).toBe(422);
      const filteredFirst = customerSegmentSearchResponseSchema.parse(
        await (await post(server, 'search', { tagId: vipTagId, search: 'Twin' })).json()
      );
      expect(filteredFirst.nextCursor).not.toBeNull();
      const filteredNext = customerSegmentSearchResponseSchema.parse(
        await (
          await post(server, 'search', {
            tagId: vipTagId,
            search: '  Twin  ',
            cursor: filteredFirst.nextCursor!,
          })
        ).json()
      );
      expect(filteredNext.matchingCount).toBe(CUSTOMER_SEGMENT_PAGE_SIZE + 3);
      expect(filteredNext.items).toHaveLength(3);
      const omittedSearch = await post(server, 'search', {
        tagId: vipTagId,
        cursor: filteredFirst.nextCursor!,
      });
      expect(omittedSearch.status).toBe(422);
      expect((await post(server, 'search', { tagId: vipTagId, cursor: 'AAAA' })).status).toBe(422);
    });

    it('keysets across pages when stored names start with U+FEFF, keeping the name intact in the cursor', async () => {
      const names = Array.from(
        { length: CUSTOMER_SEGMENT_PAGE_SIZE + 5 },
        (_, index) => `\uFEFFTEST-ONLY BOM ${String(index).padStart(2, '0')}`
      );
      const created: string[] = [];
      for (const name of names) {
        created.push(await addCustomer(tenant.workspaceId, name, [vipTagId]));
      }
      const server = app();
      const seen: string[] = [];
      const seenNames: string[] = [];
      const lastNamesOfFullPages: string[] = [];
      let cursor: string | undefined;
      do {
        const page = customerSegmentSearchResponseSchema.parse(
          await (
            await post(server, 'search', { tagId: vipTagId, ...(cursor ? { cursor } : {}) })
          ).json()
        );
        seen.push(...page.items.map((item) => item.customerId));
        seenNames.push(...page.items.map((item) => item.displayName));
        if (page.nextCursor) lastNamesOfFullPages.push(page.items.at(-1)?.displayName ?? '');
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(lastNamesOfFullPages.length).toBeGreaterThan(0);
      for (const name of lastNamesOfFullPages) expect(name.startsWith('\uFEFF')).toBe(true);
      expect(seen).toHaveLength(names.length + 2);
      expect(new Set(seen).size).toBe(seen.length);
      for (const id of created) expect(seen).toContain(id);
      expect(seenNames.filter((name) => name.startsWith('\uFEFF'))).toHaveLength(names.length);
    });

    it('treats LIKE metacharacters in the search as literal text', async () => {
      await addCustomer(tenant.workspaceId, 'TEST-ONLY 100%_!', [vipTagId]);
      await addCustomer(tenant.workspaceId, 'TEST-ONLY 100abc', [vipTagId]);
      const page = customerSegmentSearchResponseSchema.parse(
        await (await post(app(), 'search', { tagId: vipTagId, search: '100%_!' })).json()
      );
      expect(page.items.map((item) => item.displayName)).toEqual(['TEST-ONLY 100%_!']);
      expect(page.matchingCount).toBe(1);
    });
  });

  describe('retained authorization', () => {
    it('refuses a stale claim, wrong session, cross-tenant member, removed member and inactive workspace', async () => {
      expect((await post(app({ memberId: other.memberId }), 'tags', {})).status).toBe(403);
      expect((await post(app({ sessionId: randomUUID() }), 'tags', {})).status).toBe(403);
      const crossTenant = await post(app({ memberId: other.memberId }), 'search', {
        tagId: vipTagId,
      });
      expect(crossTenant.status).toBe(403);

      const retained = app();
      expect((await post(retained, 'tags', {})).status).toBe(200);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await post(retained, 'tags', {})).status).toBe(403);
      expect((await post(retained, 'search', { tagId: vipTagId })).status).toBe(403);
      await db
        .update(workspaceMembers)
        .set({ removedAt: null })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await post(retained, 'search', { tagId: vipTagId })).status).toBe(200);
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await post(retained, 'tags', {})).status).toBe(403);
      expect((await post(retained, 'search', { tagId: vipTagId })).status).toBe(403);
    });

    it('refuses a retained original member proof after the same user acquires a replacement active membership', async () => {
      const original = tenant.memberId;
      expect((await post(app(), 'tags', {})).status).toBe(200);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, original));
      const [replacement] = await db
        .insert(workspaceMembers)
        .values({
          workspaceId: tenant.workspaceId,
          userId: tenant.userId,
          displayName: 'TEST-ONLY Replacement',
          role: WorkspaceRole.AGENT,
        })
        .returning({ id: workspaceMembers.id });
      if (!replacement) throw new Error('Replacement member fixture missing.');
      const current = app({ memberId: replacement.id });
      for (const path of ['tags', 'search'] as const) {
        const body = path === 'tags' ? {} : { tagId: vipTagId };
        const refused = await post(current, path, body);
        expect(refused.status).toBe(403);
        expect(refused.headers.get('Cache-Control')).toBe('private, no-store');
        const text = JSON.stringify(await refused.json());
        expect(text).not.toMatch(/TEST-ONLY Alice|TEST-ONLY VIP/);
        // A stale middleware claim for the removed original member is also refused by the RR recheck.
        expect((await post(app({ memberId: original }), path, body)).status).toBe(403);
        // A genuinely new current proof may read, with current actor still verified by the database.
        expect(
          (await post(current, path, { ...body, expectedMemberId: replacement.id })).status
        ).toBe(200);
      }
    });

    it('refuses when the live role no longer grants the read permission despite a stale claim', async () => {
      const retained = app();
      expect((await post(retained, 'tags', {})).status).toBe(200);
      mockDeniedPermissions.add('inbox.read' satisfies Permission);
      expect((await post(retained, 'tags', {})).status).toBe(403);
      expect((await post(retained, 'search', { tagId: vipTagId })).status).toBe(403);
    });
  });

  describe('authorization at response time', () => {
    it.each(['tags', 'search'] as const)(
      'withholds a real %s snapshot after the member is removed',
      async (path) => {
        const session = async () => ({ id: tenant.userId, name: 'TEST-ONLY User', role: 'user' });
        const { findMembership } = createWorkspacesDependencies(db, session);
        const removeMember = async () => {
          await db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, tenant.memberId));
        };
        const server = createCustomerSegmentRoutes({
          getSessionUser: session,
          findMembership,
          listTags: async (request) => {
            const page = await listCustomerSegmentTags(db, request);
            await removeMember();
            return page;
          },
          searchSegment: async (request) => {
            const page = await searchCustomerSegment(db, request);
            await removeMember();
            return page;
          },
        });
        const refused = await post(server, path, path === 'tags' ? {} : { tagId: vipTagId });
        expect(refused.status).toBe(403);
        expect(refused.headers.get('Cache-Control')).toBe('private, no-store');
        expect(JSON.stringify(await refused.json())).not.toMatch(/TEST-ONLY Alice|TEST-ONLY VIP/);
      }
    );
  });

  describe('read-only', () => {
    it('changes no data and offers no write route', async () => {
      const count = async () =>
        (
          await db.execute<{ total: string }>(sql`select (
          (select count(*) from customers) + (select count(*) from customer_tags) +
          (select count(*) from tags) + (select count(*) from customer_notes)
        )::text as total`)
        )[0]!.total;
      const before = await count();
      const server = app();
      await post(server, 'tags', {});
      await post(server, 'search', { tagId: vipTagId, search: 'Alice' });
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        const response = await server.request(`${BASE(tenant.workspaceId)}/search`, { method });
        expect(response.status).toBe(404);
      }
      expect(await count()).toBe(before);
    });
  });
});
