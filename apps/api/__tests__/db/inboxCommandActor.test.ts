import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import {
  inboxConversationReads,
  inboxConversations,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { command } from '../../src/modules/inbox/commands';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import type { Command } from '../../src/modules/inbox/types';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

// Every seller write on a thread except read and arrival (covered in inboxSubmitActor): each must prove the live session actor.
const COMMANDS = ['unread', 'resolve', 'reopen', 'flag', 'unflag'] as const;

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

// One tenant with an open customer thread waiting on the seller.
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

// A second account that exists but is bound to no member.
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

// Runs one command bound to a session actor, defaulting to the fixture member's own.
const run = (
  t: Fixture,
  action: Command,
  actor: ReturnType<typeof actingAs> = actingAs(t.memberId)
) =>
  command(t.workspaceId, test.db, actor.memberId, t.conversationId, action, undefined, {
    actorUserId: actor.actorUserId,
    permissions: actor.permissions,
  });

// What a command may change: the thread's state and the member's read row. Used to prove a refusal wrote nothing.
async function footprint(t: Fixture) {
  const [thread] = await test.db
    .select({
      status: inboxConversations.status,
      needsActionManual: inboxConversations.needsActionManual,
      version: inboxConversations.version,
    })
    .from(inboxConversations)
    .where(eq(inboxConversations.id, t.conversationId));
  return { thread, reads: await test.db.select().from(inboxConversationReads) };
}

describe.each(COMMANDS)('the %s command is bound to the session actor', (action) => {
  it('applies for the bound member and refuses a call without a session actor', async () => {
    const t = await tenant();
    await run(t, action);
    await expect(
      command(
        t.workspaceId,
        test.db,
        t.memberId,
        t.conversationId,
        action,
        undefined,
        undefined as never
      )
    ).rejects.toThrow('forbidden');
  });

  it.each([
    ['a removed member', removeMember],
    ['a member rebound to another account', rebindMember],
    ['a workspace that is no longer active', suspendWorkspace],
  ])('refuses %s and writes nothing', async (_label, change) => {
    const t = await tenant();
    const before = await footprint(t);
    await change(t);
    await expect(run(t, action)).rejects.toThrow('workspace_not_found');
    expect(await footprint(t)).toEqual(before);
  });

  it('refuses an account that is not the member, another tenant, a malformed id and a narrowed claim', async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    const before = await footprint(t);
    await expect(
      run(t, action, { ...actingAs(t.memberId), actorUserId: await addUser() })
    ).rejects.toThrow('workspace_not_found');
    await expect(run(t, action, actingAs(other.memberId))).rejects.toThrow('workspace_not_found');
    await expect(run(t, action, { ...actingAs(t.memberId), actorUserId: 'user' })).rejects.toThrow(
      'forbidden'
    );
    await expect(run(t, action, actingAs(t.memberId, ['inbox.read']))).rejects.toThrow('forbidden');
    await expect(run(t, action, actingAs(t.memberId, []))).rejects.toThrow('forbidden');
    expect(await footprint(t)).toEqual(before);
  });

  it.each([
    [
      'removal',
      (tx: TestDatabase['db'], t: Fixture) =>
        tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'rebinding',
      async (tx: TestDatabase['db'], t: Fixture) =>
        tx
          .update(workspaceMembers)
          .set({ userId: await addUser() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
  ])('waits behind an uncommitted %s, then refuses and writes nothing', async (_label, change) => {
    const t = await tenant();
    const before = await footprint(t);
    const held = holdTransaction(test.db, async (tx) => {
      await change(tx as unknown as TestDatabase['db'], t);
    });
    await held.ready;
    const attempt = run(t, action);
    attempt.catch(() => undefined);
    try {
      await waitForBlockedSessions(test.db, 1);
    } finally {
      held.release();
      await held.finished;
    }
    await expect(attempt).rejects.toThrow('workspace_not_found');
    expect(await footprint(t)).toEqual(before);
  });

  it('waits behind an uncommitted role change and then acts under the role it committed', async () => {
    const t = await tenant();
    const held = holdTransaction(test.db, async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.MODERATOR })
        .where(eq(workspaceMembers.id, t.memberId));
    });
    await held.ready;
    const attempt = run(t, action);
    attempt.catch(() => undefined);
    try {
      await waitForBlockedSessions(test.db, 1);
    } finally {
      held.release();
      await held.finished;
    }
    // Every role holds inbox.reply today, so the write succeeds; this only proves it saw the committed row, not a stale one.
    await attempt;
  });
});

describe('HTTP: a membership that changes between the middleware and a thread command', () => {
  // The middleware answers with a membership and then, still before the service runs, a change commits.
  function mount(t: Fixture, sessionUserId: string, gap: () => Promise<unknown>) {
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db: test.db,
        outbound: createOutbound(true),
        getSessionUser: async () => ({ id: sessionUserId, name: 'Seller', role: 'user' }),
        findMembership: async () => {
          const claim = { memberId: t.memberId, role: WorkspaceRole.AGENT };
          await gap();
          return claim;
        },
      })
    );
    const thread = `/api/workspaces/${t.workspaceId}/inbox/conversations/${t.conversationId}`;
    const json = { 'content-type': 'application/json' };
    return {
      unread: () => app.request(`${thread}/unread`, { method: 'POST' }),
      resolve: () =>
        app.request(`${thread}/status`, {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ status: 'resolved' }),
        }),
      flag: () =>
        app.request(`${thread}/needs-action`, {
          method: 'PUT',
          headers: json,
          body: JSON.stringify({ value: true }),
        }),
    };
  }
  const calls = ['unread', 'resolve', 'flag'] as const;

  it.each(calls)('serves %s while the member is unchanged', async (call) => {
    const t = await tenant();
    expect((await mount(t, t.userId, async () => undefined)[call]()).status).toBe(200);
  });

  it.each([
    ['removal', removeMember],
    ['rebinding', rebindMember],
    ['suspension of the workspace', suspendWorkspace],
  ])('refuses every command when a %s commits in the gap', async (_label, change) => {
    for (const call of calls) {
      const t = await tenant();
      const before = await footprint(t);
      let changed = false;
      const response = await mount(t, t.userId, async () => {
        if (!changed) await change(t);
        changed = true;
      })[call]();
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
      expect(await footprint(t)).toEqual(before);
    }
  });

  it.each(calls)(
    'refuses %s for a session user that is not the member the middleware named',
    async (call) => {
      const t = await tenant();
      const before = await footprint(t);
      const response = await mount(t, await addUser(), async () => undefined)[call]();
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
      expect(await footprint(t)).toEqual(before);
    }
  );
});
