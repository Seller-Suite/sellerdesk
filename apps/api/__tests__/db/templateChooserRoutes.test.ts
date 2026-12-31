import { randomUUID } from 'node:crypto';

import { WorkspaceRole, templateChooserResponseSchema } from '@repo/contracts';
import { inboxChannels, whatsappTemplates, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createTemplateChooserRoutes } from '../../src/modules/inbox/templateChooser/routes';
import { inboxTenant } from '../utils/inboxFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Tenant = Awaited<ReturnType<typeof inboxTenant>>;

describe('Template chooser HTTP routes', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  // Insert a synthetic template row with sensible defaults for the fields a test does not care about.
  function addTemplate(
    db: Database,
    tenant: Pick<Tenant, 'workspaceId' | 'channelId'>,
    values: Partial<typeof whatsappTemplates.$inferInsert> & { name: string }
  ) {
    return db.insert(whatsappTemplates).values({
      workspaceId: tenant.workspaceId,
      channelId: tenant.channelId,
      language: 'en',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello {{1}}' }],
      lastSyncedAt: new Date('2026-05-01T10:00:00Z'),
      ...values,
    });
  }

  // Build two synthetic tenants and one router whose caller is chosen by the x-user header.
  async function fixture() {
    const { db } = test;
    const a = await inboxTenant(db);
    const b = await inboxTenant(db);
    const members = new Map([
      [a.userId + a.workspaceId, a.memberId],
      [b.userId + b.workspaceId, b.memberId],
    ]);
    const app = new Hono().route(
      '/',
      createTemplateChooserRoutes({
        db,
        getSessionUser: async (headers) => {
          const id = headers.get('x-user');
          return id ? { id, name: 'Seller', role: 'user' } : null;
        },
        findMembership: async (workspaceId, userId) => {
          const memberId = members.get(userId + workspaceId);
          return memberId ? { memberId, role: WorkspaceRole.AGENT } : null;
        },
      })
    );
    const get = (tenant: Tenant, channelId: string, query = '', user = tenant.userId) =>
      app.request(
        `/api/workspaces/${tenant.workspaceId}/inbox/channels/${channelId}/templates${query}`,
        { headers: user ? { 'x-user': user } : {} }
      );
    return { db, a, b, get, app };
  }

  it('lists only approved templates of the selected channel without provider fields', async () => {
    const { db, a, b, get } = await fixture();
    const [otherChannel] = await db
      .insert(inboxChannels)
      .values({
        workspaceId: a.workspaceId,
        displayName: 'Second',
        type: 'whatsapp',
        providerIdentityRef: randomUUID(),
        status: 'connected',
      })
      .returning();
    await addTemplate(db, a, {
      name: 'order_update',
      metaTemplateId: 'meta-1',
      category: 'UTILITY',
    });
    for (const status of ['PENDING', 'REJECTED', 'PAUSED', 'DISABLED'] as const)
      await addTemplate(db, a, { name: 'not_approved_' + status, status });
    await addTemplate(db, { ...a, channelId: otherChannel!.id }, { name: 'other_channel_only' });
    await addTemplate(db, b, { name: 'other_workspace_only' });

    const response = await get(a, a.channelId);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('private');
    const body = await response.json();
    expect(templateChooserResponseSchema.parse(body)).toBeTruthy();
    expect(body.items.map((item: { name: string }) => item.name)).toEqual(['order_update']);
    expect(body.channel).toEqual({ id: a.channelId, type: 'whatsapp', status: 'connected' });
    expect(body.items[0]).toMatchObject({
      language: 'en',
      category: 'UTILITY',
      bodyText: 'Hello {{1}}',
      parameterCount: 1,
      sendable: true,
      unsupportedReason: null,
    });
    const text = JSON.stringify(body);
    for (const leaked of ['meta-1', a.workspaceId, 'components', 'metaTemplateId', 'workspaceId'])
      expect(text).not.toContain(leaked);
    expect(body.languages).toEqual(['en']);
    expect(body.lastSyncedAt).toBe('2026-05-01T10:00:00.000Z');
  });

  it('denies other tenants, non-members, anonymous callers and non-WhatsApp channels', async () => {
    const { db, a, b, get, app } = await fixture();
    await addTemplate(db, b, { name: 'secret_b' });
    const [instagram] = await db
      .insert(inboxChannels)
      .values({
        workspaceId: a.workspaceId,
        displayName: 'IG',
        type: 'instagram',
        providerIdentityRef: randomUUID(),
        status: 'connected',
      })
      .returning();

    const foreign = await get(a, b.channelId);
    expect(foreign.status).toBe(404);
    expect((await foreign.json()).error.code).toBe('channel_not_found');
    expect(JSON.stringify(await (await get(a, b.channelId)).json())).not.toContain('secret_b');
    // A member of A cannot read B by naming B's workspace either.
    const crossWorkspace = await get(b, b.channelId, '', a.userId);
    expect(crossWorkspace.status).toBe(404);
    expect((await crossWorkspace.json()).error.code).toBe('workspace_not_found');
    expect((await get(a, a.channelId, '', '')).status).toBe(401);
    expect((await get(a, 'not-a-uuid')).status).toBe(404);
    expect((await get(a, randomUUID())).status).toBe(404);
    const unsupported = await get(a, instagram!.id);
    expect(unsupported.status).toBe(404);
    expect((await unsupported.json()).error.code).toBe('channel_not_found');
    // Validation never runs before membership, so a stranger learns nothing from a 422.
    const stranger = await app.request(
      `/api/workspaces/${b.workspaceId}/inbox/channels/${b.channelId}/templates?limit=999`,
      { headers: { 'x-user': a.userId } }
    );
    expect(stranger.status).toBe(404);
  });

  it('keeps the same template name on two channels apart and the database refuses a cross-workspace row', async () => {
    const { db, a, b, get } = await fixture();
    await addTemplate(db, a, {
      name: 'shared_name',
      components: [{ type: 'BODY', text: 'A copy' }],
    });
    await addTemplate(db, b, {
      name: 'shared_name',
      components: [{ type: 'BODY', text: 'B copy' }],
    });
    const body = await (await get(a, a.channelId)).json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].bodyText).toBe('A copy');
    expect(
      await rejectedPgCode(
        addTemplate(db, { workspaceId: a.workspaceId, channelId: b.channelId }, { name: 'forged' })
      )
    ).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
  });

  it('filters by language, reports every approved language and searches names and text literally', async () => {
    const { db, a, get } = await fixture();
    await addTemplate(db, a, {
      name: 'greeting',
      language: 'en',
      components: [{ type: 'BODY', text: 'Welcome aboard' }],
    });
    await addTemplate(db, a, {
      name: 'greeting',
      language: 'hi',
      components: [{ type: 'BODY', text: 'Swagat hai' }],
    });
    await addTemplate(db, a, {
      name: 'discount_100%',
      language: 'en',
      components: [{ type: 'BODY', text: 'Save 100% today' }],
    });
    await addTemplate(db, a, {
      name: 'plain',
      language: 'en_US',
      components: [{ type: 'BODY', text: 'Plain text' }],
    });
    await addTemplate(db, a, { name: 'rejected_only', language: 'fr', status: 'REJECTED' });
    const names = async (query: string) =>
      (
        (await (await get(a, a.channelId, query)).json()).items as {
          name: string;
          language: string;
        }[]
      ).map((item) => `${item.name}:${item.language}`);

    expect(await names('?language=hi')).toEqual(['greeting:hi']);
    expect(await names('?language=en')).toEqual(['discount_100%:en', 'greeting:en']);
    expect(await names('?language=fr')).toEqual([]);
    const filtered = await (await get(a, a.channelId, '?language=hi')).json();
    expect(filtered.languages).toEqual(['en', 'en_US', 'hi']);
    expect(await names('?q=WELCOME')).toEqual(['greeting:en']);
    expect(await names('?q=swagat&language=hi')).toEqual(['greeting:hi']);
    expect(await names('?q=100%25')).toEqual(['discount_100%:en']);
    expect(await names('?q=%25')).toEqual(['discount_100%:en']);
    expect(await names('?q=pl_in')).toEqual([]);
    expect(await names('?q=nothing-matches')).toEqual([]);
    expect(await names('?q=' + encodeURIComponent('plain'))).toEqual(['plain:en_US']);
  });

  it('reports media headers and unreadable components as not sendable without failing the list', async () => {
    const { db, a, get } = await fixture();
    await addTemplate(db, a, {
      name: 'a_media',
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Look {{1}}' },
        {
          type: 'BUTTONS',
          buttons: [{ type: 'URL', text: 'Open', url: 'https://example.test/{{1}}' }],
        },
      ],
    });
    await addTemplate(db, a, { name: 'b_broken', components: { not: 'an array' } });
    await addTemplate(db, a, {
      name: 'c_text',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Hi {{1}}' },
        { type: 'BODY', text: 'Order {{2}} is {{3}} {{3}}' },
        { type: 'FOOTER', text: 'Thanks' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Track' },
            { type: 'URL', text: 'Open', url: 'https://example.test/{{4}}' },
          ],
        },
      ],
    });
    const body = await (await get(a, a.channelId)).json();
    const [media, broken, text] = body.items;
    expect(media).toMatchObject({
      name: 'a_media',
      sendable: false,
      unsupportedReason: 'unsupported_header',
      headerText: null,
      parameterCount: 2,
    });
    expect(broken).toMatchObject({
      name: 'b_broken',
      sendable: false,
      unsupportedReason: 'unsupported_content',
      bodyText: null,
      buttons: [],
    });
    expect(text).toMatchObject({
      name: 'c_text',
      sendable: true,
      unsupportedReason: null,
      headerText: 'Hi {{1}}',
      footerText: 'Thanks',
      parameterCount: 4,
    });
    expect(text.buttons).toEqual([
      { type: 'QUICK_REPLY', text: 'Track' },
      { type: 'URL', text: 'Open' },
    ]);
    expect(JSON.stringify(body)).not.toContain('example.test');
  });

  it('pages by name and language with a stable cursor and rejects malformed input', async () => {
    const { db, a, get } = await fixture();
    for (const [name, language] of [
      ['alpha', 'en'],
      ['alpha', 'hi'],
      ['beta', 'en'],
      ['gamma', 'en'],
      ['gamma', 'hi'],
    ] as const)
      await addTemplate(db, a, { name, language });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const body: { items: { name: string; language: string }[]; cursor: string | null } = await (
        await get(a, a.channelId, '?limit=2' + (cursor ? '&cursor=' + cursor : ''))
      ).json();
      seen.push(...body.items.map((item) => `${item.name}:${item.language}`));
      cursor = body.cursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(['alpha:en', 'alpha:hi', 'beta:en', 'gamma:en', 'gamma:hi']);

    for (const query of [
      '?cursor=not*base64',
      '?cursor=' + Buffer.from('{"n":"x"}').toString('base64url'),
      '?limit=0',
      '?limit=101',
      '?limit=abc',
      '?extra=1',
      '?q=',
      '?language=' + 'x'.repeat(33),
    ]) {
      const response = await get(a, a.channelId, query);
      expect([query, response.status]).toEqual([query, 422]);
      expect((await response.json()).error.code).toBe('validation_failed');
    }
  });

  it('shows a disconnected channel honestly and drops templates that stop being approved', async () => {
    const { db, a, get } = await fixture();
    await addTemplate(db, a, { name: 'kept' });
    expect((await (await get(a, a.channelId)).json()).lastSyncedAt).toBe(
      '2026-05-01T10:00:00.000Z'
    );
    await db
      .update(inboxChannels)
      .set({ status: 'disconnected' })
      .where(eq(inboxChannels.id, a.channelId));
    const body = await (await get(a, a.channelId)).json();
    expect(body.channel.status).toBe('disconnected');
    expect(body.items).toHaveLength(1);
    await db
      .update(whatsappTemplates)
      .set({ status: 'PAUSED' })
      .where(eq(whatsappTemplates.channelId, a.channelId));
    const after = await (await get(a, a.channelId)).json();
    expect(after.items).toEqual([]);
    expect(after.languages).toEqual([]);
  });
});
