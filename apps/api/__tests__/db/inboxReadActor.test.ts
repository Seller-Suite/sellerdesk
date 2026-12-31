import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus, type Permission } from '@repo/contracts';
import { users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { countsForMember, detail, list, timeline } from '../../src/modules/inbox/queries';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction } from '../utils/transactionHolders';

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

// One tenant with one unread customer thread.
async function tenant() {
  const base = await inboxTenant(test.db);
  const inbound = await receive(base.workspaceId, test.db, {
    channelId: base.channelId,
    providerMessageId: randomUUID(),
    kind: 'text',
    origin: 'customer',
    content: 'Hello',
    identityRef: '919999999999',
    providerCreatedAt: new Date(Date.now() - 1000),
  });
  if (inbound.status !== 'inserted') throw new Error('Fixture failed');
  return { ...base, conversationId: inbound.conversationId };
}
type Fixture = Awaited<ReturnType<typeof tenant>>;

async function addUser() {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await test.db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  return user!.id;
}

const removeMember = (t: Fixture) =>
  test.db
    .update(workspaceMembers)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMembers.id, t.memberId));
const rebindMember = async (t: Fixture) =>
  test.db
    .update(workspaceMembers)
    .set({ userId: await addUser() })
    .where(eq(workspaceMembers.id, t.memberId));
const suspendWorkspace = (t: Fixture) =>
  test.db
    .update(workspaces)
    .set({ status: WorkspaceStatus.DELETING })
    .where(eq(workspaces.id, t.workspaceId));

type Reader = ReturnType<typeof actingAs>;
const readers: [string, (t: Fixture, reader: Reader) => Promise<unknown>][] = [
  ['counts', (t, reader) => countsForMember(t.workspaceId, test.db, reader)],
  ['list', (t, reader) => list(t.workspaceId, test.db, reader)],
  ['detail', (t, reader) => detail(t.workspaceId, test.db, reader, t.conversationId)],
  ['timeline', (t, reader) => timeline(t.workspaceId, test.db, reader, t.conversationId)],
];

describe.each(readers)('the %s read is bound to the session actor', (_name, read) => {
  it('serves the bound member with inbox.read claimed', async () => {
    const t = await tenant();
    await expect(read(t, actingAs(t.memberId))).resolves.toBeDefined();
  });

  it.each([
    ['a removed member', removeMember],
    ['a member rebound to another account', rebindMember],
    ['a workspace that is no longer active', suspendWorkspace],
  ])('refuses %s', async (_label, change) => {
    const t = await tenant();
    await change(t);
    await expect(read(t, actingAs(t.memberId))).rejects.toThrow('workspace_not_found');
  });

  it('refuses an account that is not the member, another tenant, and ids that are not UUIDs', async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    await expect(
      read(t, { ...actingAs(t.memberId), actorUserId: await addUser() })
    ).rejects.toThrow('workspace_not_found');
    await expect(read(t, actingAs(other.memberId))).rejects.toThrow('workspace_not_found');
    await expect(read(t, { ...actingAs(t.memberId), actorUserId: 'user' })).rejects.toThrow(
      'forbidden'
    );
  });

  it.each([
    ['no claimed permission', []],
    ['a claim without inbox.read', ['inbox.reply']],
  ] as [string, Permission[]][])('refuses %s', async (_label, permissions) => {
    const t = await tenant();
    await expect(read(t, actingAs(t.memberId, permissions))).rejects.toThrow('forbidden');
  });

  it('reads in one read-only repeatable-read snapshot', async () => {
    const t = await tenant();
    const spy = jest.spyOn(test.db, 'transaction');
    try {
      await read(t, actingAs(t.memberId));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![1]).toEqual({
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('does not wait for an uncommitted membership change, then refuses once it commits', async () => {
    const t = await tenant();
    const held = holdTransaction(test.db, async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, t.memberId));
    });
    await held.ready;
    try {
      // The snapshot sees the committed state, so the read is authorised and does not block behind the writer.
      await expect(read(t, actingAs(t.memberId))).resolves.toBeDefined();
    } finally {
      held.release();
      await held.finished;
    }
    await expect(read(t, actingAs(t.memberId))).rejects.toThrow('workspace_not_found');
  });
});

describe('HTTP: a membership that changes between the middleware and the service', () => {
  // The middleware answers with a membership and then, still before the service runs, a change commits.
  function mount(t: Fixture, sessionUserId: string, gap: () => Promise<unknown>) {
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db: test.db,
        outbound: createOutbound(true),
        getSessionUser: async () => ({ id: sessionUserId, name: 'Seller', role: 'user' }),
        findMembership: async () => {
          const claim = { memberId: t.memberId, role: WorkspaceRole.OWNER };
          await gap();
          return claim;
        },
      })
    );
    const base = `/api/workspaces/${t.workspaceId}/inbox`;
    return {
      counts: () => app.request(base + '/counts'),
      list: () => app.request(base + '/conversations'),
      detail: () => app.request(base + '/conversations/' + t.conversationId),
      timeline: () => app.request(base + '/conversations/' + t.conversationId + '/timeline'),
    };
  }
  const calls = ['counts', 'list', 'detail', 'timeline'] as const;

  it.each(calls)(
    'serves %s while the member is unchanged, with a private cache header',
    async (call) => {
      const t = await tenant();
      const response = await mount(t, t.userId, async () => undefined)[call]();
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  );

  it.each([
    ['removal', removeMember],
    ['rebinding', rebindMember],
    ['suspension of the workspace', suspendWorkspace],
  ])('refuses every read when a %s commits in the gap', async (_label, change) => {
    for (const call of calls) {
      const t = await tenant();
      let changed = false;
      const response = await mount(t, t.userId, async () => {
        if (!changed) await change(t);
        changed = true;
      })[call]();
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  });

  it.each(calls)(
    'refuses %s for a session user that is not the member the middleware named',
    async (call) => {
      const t = await tenant();
      const response = await mount(t, await addUser(), async () => undefined)[call]();
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
    }
  );
});
