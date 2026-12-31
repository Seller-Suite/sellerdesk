import { randomUUID } from 'node:crypto';

import { WorkspaceRole, WorkspaceStatus, templateChooserResponseSchema } from '@repo/contracts';
import { users, whatsappTemplates, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';

import { createApp } from '../../src/app';
import { createTemplateChooserRoutes } from '../../src/modules/inbox/templateChooser/routes';
import type { AppType } from '../../src/types';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Lets one test make a single role lack inbox.read; every other call uses the real matrix.
let roleDeniedInboxRead: string | null = null;
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return {
    ...actual,
    roleHasPermission: (role: string, permission: string) =>
      role === roleDeniedInboxRead && permission === 'inbox.read'
        ? false
        : actual.roleHasPermission(role, permission),
  };
});

describe('Template chooser actor re-check inside the read snapshot', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  afterEach(() => {
    roleDeniedInboxRead = null;
  });

  // Build a tenant whose middleware membership is a stale cached claim that the database may contradict.
  async function fixture() {
    const { db } = test;
    const tenant = await inboxTenant(db);
    const other = await inboxTenant(db);
    await db.insert(whatsappTemplates).values({
      workspaceId: tenant.workspaceId,
      channelId: tenant.channelId,
      name: 'test_only_greeting',
      language: 'en',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello' }],
      lastSyncedAt: new Date(),
      updatedAt: new Date('2026-05-01T10:00:00Z'),
    });
    let claimedMemberId = tenant.memberId;
    let beforeClaim: (() => Promise<void>) | undefined;
    const app = new Hono().route(
      '/',
      createTemplateChooserRoutes({
        db,
        getSessionUser: async (headers) => {
          const id = headers.get('x-user');
          return id ? { id, name: 'Seller', role: 'user' } : null;
        },
        // A stale claim: it never consults the live member row, and may even change it first.
        findMembership: async () => {
          await beforeClaim?.();
          return { memberId: claimedMemberId, role: WorkspaceRole.OWNER };
        },
      })
    );
    const get = (query = '', user = tenant.userId) =>
      app.request(
        `/api/workspaces/${tenant.workspaceId}/inbox/channels/${tenant.channelId}/templates${query}`,
        { headers: { 'x-user': user } }
      );
    return {
      db,
      tenant,
      other,
      get,
      claim: (memberId: string) => {
        claimedMemberId = memberId;
      },
      beforeClaimResolves: (hook: () => Promise<void>) => {
        beforeClaim = hook;
      },
    };
  }

  // Assert a refusal carries no template data at all.
  async function expectRefusal(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(body.error.code).toBe(code);
    expect(JSON.stringify(body)).not.toContain('test_only_greeting');
  }

  it('serves the current member and nobody else', async () => {
    const { get } = await fixture();
    const response = await get();
    expect(response.status).toBe(200);
    expect(templateChooserResponseSchema.parse(await response.json()).items).toHaveLength(1);
  });

  it('refuses a member removed after the route resolved it', async () => {
    const { db, tenant, get } = await fixture();
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await expectRefusal(await get(), 404, 'workspace_not_found');
  });

  it('refuses when the member is removed between the route check and the snapshot', async () => {
    const { db, tenant, get, beforeClaimResolves } = await fixture();
    beforeClaimResolves(async () => {
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
    });
    await expectRefusal(await get(), 404, 'workspace_not_found');
  });

  it('refuses a workspace that is no longer active', async () => {
    const { db, tenant, get } = await fixture();
    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, tenant.workspaceId));
    await expectRefusal(await get(), 404, 'workspace_not_found');
  });

  it('refuses a member row that belongs to another user or another workspace', async () => {
    const { tenant, other, get, claim } = await fixture();
    claim(other.memberId);
    await expectRefusal(await get(), 404, 'workspace_not_found');
    const [intruder] = await test.db
      .insert(users)
      .values({
        email: randomUUID() + '@example.test',
        name: 'Other',
        username: 'o_' + randomUUID().replaceAll('-', '').slice(0, 12),
      })
      .returning();
    claim(tenant.memberId);
    await expectRefusal(await get('', intruder!.id), 404, 'workspace_not_found');
  });

  it('refuses on the live database role, not the role the route claimed', async () => {
    const { db, tenant, get } = await fixture();
    // The route still claims OWNER; the member row now holds a role the matrix denies inbox.read.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.MODERATOR })
      .where(eq(workspaceMembers.id, tenant.memberId));
    roleDeniedInboxRead = WorkspaceRole.MODERATOR;
    await expectRefusal(await get(), 403, 'forbidden');
    roleDeniedInboxRead = null;
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await get()).status).toBe(200);
  });

  it('reads one exact template and reports its revision and de-approval', async () => {
    const { db, tenant, get } = await fixture();
    await db.insert(whatsappTemplates).values({
      workspaceId: tenant.workspaceId,
      channelId: tenant.channelId,
      name: 'test_only_greeting_long',
      language: 'en',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello again' }],
      lastSyncedAt: new Date(),
    });
    const exact = await (await get('?name=test_only_greeting&language=en')).json();
    expect(exact.items.map((item: { name: string }) => item.name)).toEqual(['test_only_greeting']);
    expect(exact.items[0].revision).toBe('2026-05-01T10:00:00.000Z');
    await db
      .update(whatsappTemplates)
      .set({ updatedAt: new Date('2026-05-02T10:00:00Z') })
      .where(eq(whatsappTemplates.name, 'test_only_greeting'));
    expect(
      (await (await get('?name=test_only_greeting&language=en')).json()).items[0].revision
    ).toBe('2026-05-02T10:00:00.000Z');
    await db
      .update(whatsappTemplates)
      .set({ status: 'PAUSED' })
      .where(eq(whatsappTemplates.name, 'test_only_greeting'));
    expect((await (await get('?name=test_only_greeting&language=en')).json()).items).toEqual([]);
    expect((await get('?name=' + 'x'.repeat(513))).status).toBe(422);
  });

  it('works through the typed transport of the composed app with the same re-check', async () => {
    const { db, tenant } = await fixture();
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      templateChooserRoutes: createTemplateChooserRoutes({
        db,
        getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId: tenant.memberId, role: WorkspaceRole.AGENT }),
      }),
    });
    const client = hc<AppType>('http://api.test', {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input as string, init),
    });
    const route = client.api.workspaces[':workspaceId'].inbox.channels[':channelId'].templates;
    const param = { workspaceId: tenant.workspaceId, channelId: tenant.channelId };
    const ok = await route.$get({ param, query: { language: 'en' } });
    expect(ok.status).toBe(200);
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await route.$get({ param, query: {} })).status).toBe(404);
  });
});
