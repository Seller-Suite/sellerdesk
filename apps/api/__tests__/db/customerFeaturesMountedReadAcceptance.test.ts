import {
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  WorkspaceRole,
} from '@repo/contracts';
import {
  auditEvents,
  customerNotes,
  customers,
  customerTags,
  tags,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApiClient } from '../../../../packages/api-client/src/client';
import { getCustomerDirectoryDetail } from '../../../../packages/api-client/src/customerDirectory';
import {
  createCustomerProfileEditClient,
  readCustomerProfileOpening,
  saveCustomerProfileEdit,
} from '../../../../packages/api-client/src/customerProfileEdit';
import {
  addCustomerTagLink,
  createCustomerTagsClient,
  readCustomerTagPage,
  removeCustomerTagLink,
} from '../../../../packages/api-client/src/customerTags';
import {
  createCustomerNotesClient,
  readCustomerNotes,
} from '../../../../packages/api-client/src/customerNotes';
import { createApp } from '../../src/app';
import {
  getCustomerDirectoryDetail as readDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerFeaturesRoutes } from '../../src/modules/customers/customerFeaturesRoutes';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { catalogTenant } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const BASE = 'http://synthetic.test';
const ORIGIN = 'https://seller-test.example';
const SESSION = 'TEST-ONLY session';
const PRIVATE = 'private, no-store';

/** The whole customer persistence subset must stay byte-for-byte unchanged after these reads and denied writes. */
async function snapshot(db: Database) {
  return {
    customers: await db.select().from(customers).orderBy(customers.id),
    tags: await db.select().from(tags).orderBy(tags.id),
    links: await db
      .select()
      .from(customerTags)
      .orderBy(customerTags.customerId, customerTags.tagId),
    notes: await db.select().from(customerNotes).orderBy(customerNotes.id),
    audit: await db.select().from(auditEvents).orderBy(auditEvents.id),
  };
}

describe('actual createApp mounted customer reads on real PostgreSQL', () => {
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

  /** Seed synthetic rows, then use the real directory, Inbox, workspace and feature routers and global CORS. */
  async function fixture() {
    const actor = await catalogTenant(db, WorkspaceRole.AGENT);
    const rival = await catalogTenant(db, WorkspaceRole.ADMIN);
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: actor.workspaceId,
        displayName: 'TEST-ONLY customer',
        locationLabel: 'TEST-ONLY location',
      })
      .returning();
    const [foreign] = await db
      .insert(customers)
      .values({
        workspaceId: rival.workspaceId,
        displayName: 'TEST-ONLY foreign customer',
        locationLabel: 'TEST-ONLY foreign location',
      })
      .returning();
    const [tag] = await db
      .insert(tags)
      .values({
        workspaceId: actor.workspaceId,
        name: 'TEST-ONLY tag',
        nameKey: 'test-only tag',
      })
      .returning();
    await db.insert(customerTags).values({
      workspaceId: actor.workspaceId,
      customerId: customer!.id,
      tagId: tag!.id,
      createdByMemberId: actor.memberId,
    });
    await db.insert(customerNotes).values({
      workspaceId: actor.workspaceId,
      customerId: customer!.id,
      authorMemberId: actor.memberId,
      body: 'TEST-ONLY private note',
    });

    let currentUser: string | null = actor.userId;
    const dependencies = createWorkspacesDependencies(db, async () =>
      currentUser === null
        ? null
        : {
            id: currentUser,
            name: 'TEST-ONLY actor',
            role: 'user',
          }
    );
    const app = createApp({
      corsOrigins: [ORIGIN],
      authHandler: new Hono() as never,
      productRoutes: new Hono() as never,
      inboxRoutes: createInboxRoutes({ ...dependencies, db, outbound: createOutbound(false) }),
      workspaceRoutes: createWorkspaceRoutes(dependencies),
      customerDirectoryRoutes: createCustomerDirectoryRoutes({
        ...dependencies,
        listCustomers: (request) => listCustomerDirectory(db, request),
        readCustomer: (request) => readDetail(db, request),
      }),
      customerFeaturesRoutes: createCustomerFeaturesRoutes({
        ...dependencies,
        db,
        writesEnabled: false,
      }),
    });
    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      req.headers.set('Origin', ORIGIN);
      const response = await app.fetch(req);
      expect(response.headers.get('cache-control')).toBe(PRIVATE);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
      expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
      return response;
    };
    const scope = { ...actor, customerId: customer!.id, sessionId: SESSION };
    const profile = { ...scope, client: createCustomerProfileEditClient(BASE, { fetch: request }) };
    const assigned = { ...scope, client: createCustomerTagsClient(BASE, { fetch: request }) };
    const notes = { ...scope, client: createCustomerNotesClient(BASE, { fetch: request }) };
    const client = createApiClient(BASE, { fetch: request });
    const prefix = '/api/workspaces/' + actor.workspaceId + '/inbox/customers/' + customer!.id;
    const headers = {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      [CUSTOMER_TAG_MEMBER_HEADER]: actor.memberId,
      [CUSTOMER_TAG_USER_HEADER]: actor.userId,
    };
    return {
      app,
      actor,
      rival,
      profile,
      assigned,
      notes,
      client,
      prefix,
      headers,
      tagId: tag!.id,
      foreignId: foreign!.id,
      switchUser: (userId: string | null) => {
        currentUser = userId;
      },
      readProfile: () =>
        readCustomerProfileOpening(profile.client, profile, (attempt) => attempt === profile),
      readAssigned: () =>
        readCustomerTagPage(assigned.client, assigned, (attempt) => attempt === assigned),
      readNotes: () => readCustomerNotes(notes.client, notes, (attempt) => attempt === notes),
    };
  }

  it('serves the existing directory and the three strictly scoped private reads using the same real root routes', async () => {
    const f = await fixture();
    const before = await snapshot(db);
    const detail = await getCustomerDirectoryDetail(
      f.client,
      f.actor.workspaceId,
      f.profile.customerId
    );
    expect(detail).toMatchObject({
      customerId: f.profile.customerId,
      displayName: 'TEST-ONLY customer',
    });
    const [profile, assigned, notes] = await Promise.all([
      f.readProfile(),
      f.readAssigned(),
      f.readNotes(),
    ]);
    expect(profile).toMatchObject({
      workspaceId: f.actor.workspaceId,
      customerId: f.profile.customerId,
      memberId: f.actor.memberId,
      userId: f.actor.userId,
      displayName: detail.displayName,
      locationLabel: 'TEST-ONLY location',
      version: 1,
    });
    expect(assigned).toEqual({
      actor: { ...f.actor },
      customerId: f.profile.customerId,
      customerVersion: profile.version,
      items: [{ id: f.tagId, name: 'TEST-ONLY tag' }],
      nextCursor: null,
    });
    expect(notes).toMatchObject({
      workspaceId: f.actor.workspaceId,
      memberId: f.actor.memberId,
      customerId: f.profile.customerId,
      items: [{ body: 'TEST-ONLY private note' }],
      nextCursor: null,
    });
    expect(Object.keys(notes.items[0]!).sort()).toEqual(['body', 'createdAt', 'id', 'updatedAt']);
    expect(await snapshot(db)).toEqual(before);
  });

  it('uses actual configured-origin CORS for both expected actor headers, without allowing DELETE', async () => {
    const f = await fixture();
    const before = await snapshot(db);
    const preflight = (origin: string, suffix: string, method: string, headers: string) =>
      f.app.request(f.prefix + suffix, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': method,
          'Access-Control-Request-Headers': headers,
        },
      });
    const requested = CUSTOMER_TAG_MEMBER_HEADER + ', ' + CUSTOMER_TAG_USER_HEADER;
    const allowed = await preflight(ORIGIN, '/tags', 'GET', requested);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const methods = allowed.headers
      .get('Access-Control-Allow-Methods')!
      .split(',')
      .map((x) => x.trim());
    expect(methods).toContain('GET');
    expect(methods).toContain('POST');
    expect(methods).not.toContain('DELETE');
    const headers = allowed.headers
      .get('Access-Control-Allow-Headers')!
      .toLowerCase()
      .split(',')
      .map((x) => x.trim());
    expect(headers).toEqual(
      expect.arrayContaining([
        CUSTOMER_TAG_MEMBER_HEADER.toLowerCase(),
        CUSTOMER_TAG_USER_HEADER.toLowerCase(),
        'content-type',
      ])
    );
    for (const suffix of ['/profile/actor-bound', '/notes/actor-bound']) {
      const result = await preflight(ORIGIN, suffix, 'POST', 'content-type');
      expect(result.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    }
    expect(
      (await preflight('https://foreign.example', '/tags', 'GET', requested)).headers.get(
        'Access-Control-Allow-Origin'
      )
    ).toBeNull();
    const deletion = await preflight(ORIGIN, '/tags/' + f.tagId, 'DELETE', requested);
    expect(
      deletion.headers
        .get('Access-Control-Allow-Methods')!
        .split(',')
        .map((x) => x.trim())
    ).not.toContain('DELETE');
    expect(await snapshot(db)).toEqual(before);
  });

  it('keeps all customer changes unavailable, even to a valid member with otherwise valid claims', async () => {
    const f = await fixture();
    const before = await snapshot(db);
    const profileAttempt = { ...f.profile, expectedVersion: 1 };
    await expect(
      saveCustomerProfileEdit(
        f.profile.client,
        profileAttempt,
        { displayName: 'TEST-ONLY edit' },
        (x) => x === profileAttempt
      )
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      addCustomerTagLink(f.assigned.client, f.assigned, (x) => x === f.assigned, {
        expectedCustomerVersion: 1,
        tag: { kind: 'name', name: 'TEST-ONLY new tag' },
      })
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      removeCustomerTagLink(f.assigned.client, f.assigned, (x) => x === f.assigned, f.tagId, {
        expectedCustomerVersion: 1,
      })
    ).rejects.toMatchObject({ status: 503 });
    for (const [method, path] of [
      ['POST', '/notes'],
      ['PATCH', '/notes/' + f.profile.customerId],
      ['DELETE', '/notes/' + f.profile.customerId],
      ['DELETE', ''],
    ]) {
      const response = await f.app.request(f.prefix + path, { method, headers: f.headers });
      expect(response.status).toBe(404);
    }
    expect(await snapshot(db)).toEqual(before);
  });

  it('refuses foreign targets, forged actor claims, removed members and signed-out sessions before exposing rows', async () => {
    const f = await fixture();
    const before = await snapshot(db);
    const read = (
      suffix: string,
      method: string,
      options: { target?: string; userId?: string } = {}
    ) => {
      const claims = {
        expectedMemberId: f.actor.memberId,
        expectedUserId: options.userId ?? f.actor.userId,
      };
      return f.app.request(
        f.prefix.replace(f.profile.customerId, options.target ?? f.profile.customerId) + suffix,
        {
          method,
          headers: { ...f.headers, [CUSTOMER_TAG_USER_HEADER]: claims.expectedUserId },
          ...(method === 'POST' ? { body: JSON.stringify(claims) } : {}),
        }
      );
    };
    const routes = [
      ['/profile/actor-bound', 'POST'],
      ['/tags', 'GET'],
      ['/notes/actor-bound', 'POST'],
    ] as const;
    for (const [suffix, method] of routes) {
      for (const options of [{ target: f.foreignId }, { userId: f.rival.userId }]) {
        const response = await read(suffix, method, options);
        expect(response.status).toBe(404);
        expect(response.headers.get('Cache-Control')).toBe(PRIVATE);
        expect(JSON.stringify(await response.json())).not.toContain('TEST-ONLY');
      }
    }
    f.switchUser(null);
    for (const [suffix, method] of routes) {
      const response = await read(suffix, method);
      expect(response.status).toBe(401);
      expect(response.headers.get('Cache-Control')).toBe(PRIVATE);
    }
    f.switchUser(f.rival.userId);
    for (const [suffix, method] of routes) {
      const response = await read(suffix, method);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toBe(PRIVATE);
    }
    f.switchUser(f.actor.userId);
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, f.actor.memberId));
    for (const [suffix, method] of routes) {
      const response = await read(suffix, method);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toBe(PRIVATE);
    }
    expect(await snapshot(db)).toEqual(before);
  });
});
