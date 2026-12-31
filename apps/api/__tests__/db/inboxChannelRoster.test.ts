import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { inboxChannels, users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';
import { createInboxChannelRosterRoutes } from '../../src/modules/inbox/channelRoster/routes';
import { listChannelRoster } from '../../src/modules/inbox/channelRoster/queries';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
});

// Invented values that must never appear in a roster answer.
const SECRETS = {
  providerIdentityRef: 'PROVIDER-REF-SECRET-1234',
  wabaId: 'WABA-SECRET-5678',
  handle: '@secret_handle',
  statusReason: 'SECRET reason text',
  qualityRating: 'SECRET-QUALITY',
};

type Fixture = Awaited<ReturnType<typeof inboxTenant>>;

// One tenant (its fixture channel is the first row) plus `extra` more channels created in order, each with provider-only fields.
async function tenant(extra = 0) {
  const base = await inboxTenant(test.db);
  const ids = [base.channelId];
  for (let index = 0; index < extra; index += 1) {
    const [channel] = await test.db
      .insert(inboxChannels)
      .values({
        workspaceId: base.workspaceId,
        displayName: `Shop ${index}`,
        type: index % 2 ? 'instagram' : 'whatsapp',
        providerIdentityRef: `${SECRETS.providerIdentityRef}-${randomUUID()}`,
        wabaId: index % 2 ? null : SECRETS.wabaId,
        handle: SECRETS.handle,
        status: (['connected', 'disconnected', 'error', 'reauthorization_required'] as const)[
          index % 4
        ],
        statusReason: SECRETS.statusReason,
        qualityRating: SECRETS.qualityRating,
        createdAt: new Date(Date.UTC(2030, 0, 1, 0, 0, index + 1)),
      })
      .returning({ id: inboxChannels.id });
    ids.push(channel!.id);
  }
  return { ...base, ids };
}

async function addUser() {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await test.db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  return user!.id;
}

// Mounts the real roster routes under the inbox prefix. `members` names who is a member of which workspace.
function mount(
  t: Pick<Fixture, 'workspaceId' | 'memberId' | 'userId'>,
  {
    sessionUserId = t.userId as string | null,
    gap = async () => {},
    role = WorkspaceRole.AGENT as WorkspaceRole,
  } = {}
) {
  const app = new Hono().route(
    '/api/workspaces/:workspaceId/inbox',
    createInboxChannelRosterRoutes({
      db: test.db,
      getSessionUser: async () =>
        sessionUserId ? { id: sessionUserId, name: 'Seller', role: 'user' } : null,
      findMembership: async (id) => {
        if (id !== t.workspaceId) return null;
        const claim = { memberId: t.memberId, role };
        await gap();
        return claim;
      },
    })
  );
  const path = (workspaceId = t.workspaceId, query = '') =>
    `/api/workspaces/${workspaceId}/inbox/channels${query}`;
  return {
    app,
    path,
    get: (query = '', workspaceId = t.workspaceId) => app.request(path(workspaceId, query)),
  };
}

describe('GET /inbox/channels over real Postgres', () => {
  it('returns exactly id, type, displayName and status, and never a provider, credential or timestamp field', async () => {
    const t = await tenant(4);
    const response = await mount(t).get();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['cursor', 'items', 'workspaceId']);
    expect(body.workspaceId).toBe(t.workspaceId);
    expect(body.cursor).toBeNull();
    // The fixture channel has no conversation and is still listed: the roster is not inferred from conversations.
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining(t.ids)
    );
    expect(body.items).toHaveLength(5);
    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(['displayName', 'id', 'status', 'type']);
    }
    const statuses = body.items.map((item: { status: string }) => item.status);
    expect(statuses).toEqual(
      expect.arrayContaining(['connected', 'disconnected', 'error', 'reauthorization_required'])
    );
    const text = JSON.stringify(body);
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    expect(text).not.toMatch(
      /providerIdentityRef|wabaId|handle|credential|token|createdAt|version/i
    );
  });

  it('returns a display name the database counts in code points, even when it is over 120 UTF-16 units', async () => {
    const t = await tenant();
    const emoji = '\u{1F600}';
    const names = [
      emoji.repeat(120),
      'Caf\u00e9 \u{1F6CD}\uFE0F \u{1D49C}\u{1D49D} \u0928\u092E\u0938\u094D\u0924\u0947',
      'a'.repeat(119) + emoji,
    ];
    expect(names[0]!.length).toBe(240);
    for (const [index, displayName] of names.entries()) {
      await test.db.insert(inboxChannels).values({
        workspaceId: t.workspaceId,
        displayName,
        type: 'instagram',
        providerIdentityRef: randomUUID(),
        status: 'connected',
        createdAt: new Date(Date.UTC(2030, 0, 1, 0, 0, index + 1)),
      });
    }
    // The database check is the source of the limit: 121 code points are refused there, 120 emoji are not.
    await expect(
      test.db.insert(inboxChannels).values({
        workspaceId: t.workspaceId,
        displayName: emoji.repeat(121),
        type: 'instagram',
        providerIdentityRef: randomUUID(),
      })
    ).rejects.toBeDefined();
    const response = await mount(t).get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.slice(1).map((item: { displayName: string }) => item.displayName)).toEqual(
      names
    );
  });

  it('lists only the requested workspace and refuses another workspace the session is not a member of', async () => {
    const t = await tenant(2);
    const other = await tenant(3);
    const own = await (await mount(t).get()).json();
    const ownIds = own.items.map((item: { id: string }) => item.id);
    expect(ownIds.sort()).toEqual([...t.ids].sort());
    for (const id of other.ids) expect(ownIds).not.toContain(id);
    // A member of A asking for B is the same 404 as an unknown workspace, with nothing about B in it.
    const foreign = await mount(t).get('', other.workspaceId);
    expect(foreign.status).toBe(404);
    const refused = await foreign.json();
    expect(refused.error.code).toBe('workspace_not_found');
    expect(JSON.stringify(refused)).not.toContain(other.ids[0]);
    expect(foreign.headers.get('cache-control')).toBe('private, no-store');
  });

  it('keeps tenants apart even when a cursor issued for another tenant is replayed', async () => {
    const t = await tenant(4);
    const other = await tenant(4);
    const otherPage = await (await mount(other).get('?limit=2')).json();
    const replay = await (await mount(t).get('?limit=50&cursor=' + otherPage.cursor)).json();
    for (const item of replay.items) expect(other.ids).not.toContain(item.id);
    for (const item of replay.items) expect(t.ids).toContain(item.id);
  });

  it('pages by a bounded keyset cursor without duplicates or gaps, oldest first', async () => {
    const t = await tenant(6);
    const { get } = mount(t);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const response = await get('?limit=3' + (cursor ? '&cursor=' + cursor : ''));
      expect(response.status).toBe(200);
      const page = await response.json();
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.cursor;
      if (cursor) {
        expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(cursor.length).toBeLessThanOrEqual(256);
      }
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(seen.slice(1)).toEqual(t.ids.slice(1));
  });

  it('refuses unknown, repeated, out-of-range and forged query input with a generic 422', async () => {
    const t = await tenant(1);
    const { get } = mount(t);
    const queries = [
      '?channelId=' + randomUUID(),
      '?workspaceId=' + randomUUID(),
      '?q=shop',
      '?tab=all',
      '?limit=0',
      '?limit=51',
      '?limit=abc',
      '?limit=-1',
      '?limit=1&limit=2',
      '?cursor=e30',
      '?cursor=not+a+token!',
      '?cursor=' + 'a'.repeat(257),
      '?cursor=' + Buffer.from(JSON.stringify({ t: 'x', id: 'y' })).toString('base64url'),
      '?cursor=' +
        Buffer.from(
          JSON.stringify({ t: new Date().toISOString(), id: randomUUID(), x: 1 })
        ).toString('base64url'),
    ];
    for (const query of queries) {
      const response = await get(query);
      expect([query, response.status]).toEqual([query, 422]);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect((await response.json()).error.code).toBe('validation_failed');
    }
    expect((await get('?limit=50')).status).toBe(200);
    expect((await get('?limit=1')).status).toBe(200);
  });

  it('reads in one read-only repeatable-read snapshot', async () => {
    const t = await tenant(2);
    const { get } = mount(t);
    const spy = jest.spyOn(test.db, 'transaction');
    try {
      expect((await get()).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![1]).toEqual({
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    [
      'removal',
      (t: Fixture) =>
        test.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'rebinding to another account',
      async (t: Fixture) =>
        test.db
          .update(workspaceMembers)
          .set({ userId: await addUser() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'suspension of the workspace',
      (t: Fixture) =>
        test.db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, t.workspaceId)),
    ],
  ])('fails closed when a %s commits after the middleware answered', async (_label, change) => {
    const t = await tenant(2);
    let changed = false;
    const { get } = mount(t, {
      gap: async () => {
        if (!changed) await change(t);
        changed = true;
      },
    });
    const response = await get();
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('workspace_not_found');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('refuses a session user that is not the member the middleware named', async () => {
    const t = await tenant(1);
    const response = await mount(t, { sessionUserId: await addUser() }).get();
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('workspace_not_found');
  });

  it('marks an unauthenticated refusal no-store and reveals nothing', async () => {
    const t = await tenant(1);
    const response = await mount(t, { sessionUserId: null }).get();
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.stringify(await response.json())).not.toContain(t.channelId);
  });

  it('needs the current role to grant inbox.read, and a claim can only narrow it', async () => {
    const t = await tenant(2);
    const { memberId, workspaceId } = t;
    const reader = actingAs(memberId, ['inbox.read']);
    await expect(listChannelRoster(workspaceId, test.db, reader)).resolves.toMatchObject({
      cursor: null,
    });
    // A claim without inbox.read is forbidden even though the stored role grants it.
    await expect(
      listChannelRoster(workspaceId, test.db, actingAs(memberId, ['inbox.reply']))
    ).rejects.toThrow('forbidden');
    await expect(
      listChannelRoster(workspaceId, test.db, { ...reader, permissions: [] })
    ).rejects.toThrow('forbidden');
    // A claim of the right permission by the wrong user, member or workspace never reads.
    await expect(
      listChannelRoster(workspaceId, test.db, { ...reader, actorUserId: await addUser() })
    ).rejects.toThrow('workspace_not_found');
    await expect(
      listChannelRoster(workspaceId, test.db, { ...reader, memberId: randomUUID() })
    ).rejects.toThrow('workspace_not_found');
    await expect(listChannelRoster(randomUUID(), test.db, reader)).rejects.toThrow(
      'workspace_not_found'
    );
    await expect(listChannelRoster('not-a-uuid', test.db, reader)).rejects.toThrow('forbidden');
  });

  it('answers the typed Hono client exactly as the Expo helper sends it', async () => {
    const t = await tenant(4);
    const { app } = mount(t);
    const requested: string[] = [];
    const client = hc<typeof app>('http://api.test', {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        requested.push(String(input));
        return app.request(String(input), init);
      },
    });
    const read = (query: { limit?: string; cursor?: string }) =>
      client.api.workspaces[':workspaceId'].inbox.channels.$get(
        { param: { workspaceId: t.workspaceId }, query },
        { init: { cache: 'no-store', signal: new AbortController().signal } }
      );
    const first = await read({ limit: '2' });
    expect(first.status).toBe(200);
    const firstPage = await first.json();
    if (!('cursor' in firstPage) || !firstPage.cursor) throw new Error('Expected a cursor');
    const second = await read({ limit: '50', cursor: firstPage.cursor });
    const secondPage = await second.json();
    if (!('items' in secondPage)) throw new Error('Expected items');
    expect([...firstPage.items, ...secondPage.items].map((item) => item.id)).toEqual(t.ids);
    expect(requested[0]).toBe(
      `http://api.test/api/workspaces/${t.workspaceId}/inbox/channels?limit=2`
    );
  });

  it('never writes: the roster leaves every channel row untouched', async () => {
    const t = await tenant(3);
    const before = await test.db.select().from(inboxChannels).orderBy(inboxChannels.id);
    await mount(t).get();
    await mount(t).get('?limit=1');
    const after = await test.db.select().from(inboxChannels).orderBy(inboxChannels.id);
    expect(after).toEqual(before);
  });
});
