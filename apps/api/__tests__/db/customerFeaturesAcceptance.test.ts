import {
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  WorkspaceRole,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  customerNotes,
  tags,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { cors } from 'hono/cors';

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
import { createCustomerFeaturesRoutes } from '../../src/modules/customers/customerFeaturesRoutes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createApp } from '../../src/app';
import { catalogTenant } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const BASE = 'http://synthetic.test';
const ORIGIN = 'https://seller-test.example';
const SESSION = 'TEST-ONLY session';
describe('combined staged customer features on real PostgreSQL', () => {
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

  async function fixture(writesEnabled = true) {
    const actor = await catalogTenant(db, WorkspaceRole.ADMIN);
    const rival = await catalogTenant(db, WorkspaceRole.ADMIN);
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: actor.workspaceId,
        displayName: 'TEST-ONLY customer',
        locationLabel: 'TEST location',
      })
      .returning();
    const customerId = customer!.id;
    const [foreign] = await db
      .insert(customers)
      .values({ workspaceId: rival.workspaceId, displayName: 'TEST-ONLY foreign' })
      .returning();
    await db.insert(customerNotes).values({
      workspaceId: actor.workspaceId,
      customerId,
      authorMemberId: actor.memberId,
      body: 'TEST-ONLY note',
    });
    let currentUser = actor.userId;
    const dependencies = createWorkspacesDependencies(db, async () => ({
      id: currentUser,
      name: 'TEST-ONLY actor',
      role: 'user',
    }));
    // Only this disposable test app allows the staged expected headers and DELETE. The production CORS/mount is untouched.
    const app = new Hono()
      .use(
        '*',
        cors({
          origin: [ORIGIN],
          credentials: true,
          allowMethods: ['GET', 'POST', 'PATCH', 'DELETE'],
          allowHeaders: ['Content-Type', CUSTOMER_TAG_MEMBER_HEADER, CUSTOMER_TAG_USER_HEADER],
        })
      )
      .route('/', createCustomerFeaturesRoutes({ ...dependencies, db, writesEnabled }));
    const request = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await app.fetch(new Request(input, init));
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return response;
    };
    const profileClient = createCustomerProfileEditClient(BASE, { fetch: request });
    const tagsClient = createCustomerTagsClient(BASE, { fetch: request });
    const notesClient = createCustomerNotesClient(BASE, { fetch: request });
    const scope = { ...actor, customerId, sessionId: SESSION };
    const profile = { ...scope, client: profileClient };
    const tag = { ...scope, client: tagsClient };
    const notes = { ...scope, client: notesClient };
    const read = () => readCustomerProfileOpening(profileClient, profile, (x) => x === profile);
    const save = (version: number) => {
      const attempt = { ...profile, expectedVersion: version };
      return saveCustomerProfileEdit(
        profileClient,
        attempt,
        { displayName: 'TEST-ONLY renamed' },
        (x) => x === attempt
      );
    };
    const add = (expectedCustomerVersion: number) =>
      addCustomerTagLink(tagsClient, tag, (x) => x === tag, {
        expectedCustomerVersion,
        tag: { kind: 'name', name: 'TEST-ONLY VIP' },
      });
    return {
      actor,
      rival,
      app,
      profile,
      tag,
      notes,
      read,
      save,
      add,
      foreign: foreign!.id,
      switchUser: () => {
        currentUser = rival.userId;
      },
    };
  }

  it('uses one coherent revision for profile and tags; notes stay read-only and scoped', async () => {
    const f = await fixture();
    const initial = await f.read();
    const assigned = await readCustomerTagPage(f.tag.client, f.tag, (x) => x === f.tag);
    expect(initial).toMatchObject({
      userId: f.actor.userId,
      memberId: f.actor.memberId,
      version: 1,
      locationLabel: 'TEST location',
    });
    expect(assigned.customerVersion).toBe(initial.version);
    const results = await Promise.allSettled([f.save(initial.version), f.add(initial.version)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { status: 409 },
    });
    const next = await f.read();
    expect(next.version).toBe(2);
    const nextAssigned = await readCustomerTagPage(f.tag.client, f.tag, (x) => x === f.tag);
    expect(nextAssigned.customerVersion).toBe(2);
    if (nextAssigned.items.length) await f.save(2);
    else await f.add(2);
    const third = await f.read();
    const linked = await readCustomerTagPage(f.tag.client, f.tag, (x) => x === f.tag);
    expect(third.version).toBe(3);
    expect(linked.items).toHaveLength(1);
    expect(linked.customerVersion).toBe(3);
    await removeCustomerTagLink(f.tag.client, f.tag, (x) => x === f.tag, linked.items[0]!.id, {
      expectedCustomerVersion: 3,
    });
    expect((await f.read()).version).toBe(4);
    expect(await db.select().from(customerTags)).toHaveLength(0);
    expect(await db.select().from(tags)).toHaveLength(1);
    const notes = await readCustomerNotes(f.notes.client, f.notes, (x) => x === f.notes);
    expect(notes.items.map((n) => n.body)).toEqual(['TEST-ONLY note']);
    expect(JSON.stringify(notes)).not.toContain('authorMemberId');
    expect(await db.select().from(customerNotes)).toHaveLength(1);
  });

  it('refuses body actor spoofing, a foreign customer, retired user and erased customer', async () => {
    const f = await fixture();
    const spoof = { ...f.profile, userId: f.rival.userId };
    await expect(readCustomerProfileOpening(spoof.client, spoof, () => true)).rejects.toMatchObject(
      { status: 404 }
    );
    const target = { ...f.profile, customerId: f.foreign };
    await expect(
      readCustomerProfileOpening(target.client, target, () => true)
    ).rejects.toMatchObject({ status: 404 });
    await db
      .update(customers)
      .set({ erasedAt: new Date() })
      .where(eq(customers.id, f.profile.customerId));
    await expect(f.read()).rejects.toMatchObject({ status: 404 });
    await expect(f.save(1)).rejects.toMatchObject({ status: 404 });
    await expect(readCustomerTagPage(f.tag.client, f.tag, () => true)).rejects.toMatchObject({
      status: 404,
    });
    await expect(readCustomerNotes(f.notes.client, f.notes, () => true)).rejects.toMatchObject({
      status: 404,
    });
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, f.actor.memberId));
    await expect(f.read()).rejects.toMatchObject({ status: 404 });
    f.switchUser();
    await expect(f.read()).rejects.toMatchObject({ status: 404 });
    expect(await db.select().from(tags)).toHaveLength(0);
  });

  it('keeps all ordinary routes unmounted, staged writes default closed, and synthetic CORS constrained', async () => {
    const f = await fixture(false);
    expect((await f.read()).version).toBe(1);
    await expect(f.save(1)).rejects.toMatchObject({ status: 503 });
    await expect(f.add(1)).rejects.toMatchObject({ status: 503 });
    const prefix =
      '/api/workspaces/' + f.actor.workspaceId + '/inbox/customers/' + f.profile.customerId;
    const preflight = (origin: string) =>
      f.app.request(prefix + '/tags/' + f.profile.customerId, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'DELETE',
          'Access-Control-Request-Headers':
            CUSTOMER_TAG_MEMBER_HEADER + ', ' + CUSTOMER_TAG_USER_HEADER,
        },
      });
    const allowed = await preflight(ORIGIN);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(allowed.headers.get('access-control-allow-methods')).toContain('DELETE');
    expect(allowed.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      CUSTOMER_TAG_USER_HEADER.toLowerCase()
    );
    expect(
      (await preflight('https://foreign.example')).headers.get('access-control-allow-origin')
    ).toBeNull();
    const ordinary = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
    });
    for (const [path, method] of [
      [prefix + '/profile/actor-bound', 'POST'],
      [prefix + '/tags', 'GET'],
      [prefix + '/notes/actor-bound', 'POST'],
      [prefix, 'PATCH'],
    ]) {
      expect((await ordinary.request(path!, { method })).status).toBe(404);
    }
  });
});
