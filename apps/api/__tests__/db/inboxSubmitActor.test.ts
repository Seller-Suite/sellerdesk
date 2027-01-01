import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus, type Permission } from '@repo/contracts';
import {
  inboxChannels,
  inboxConversationReads,
  inboxConversations,
  inboxMessages,
  inboxOutbox,
  inboxSendAttempts,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { command } from '../../src/modules/inbox/commands';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { authorizeInboxActor } from '../../src/modules/inbox/repository';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

const outbound = createOutbound(true);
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

// One tenant with an open customer thread and a builder for private-note writes bound to its member.
async function tenant() {
  const { db } = test;
  const base = await inboxTenant(db);
  const inbound = await receive(base.workspaceId, db, {
    channelId: base.channelId,
    providerMessageId: randomUUID(),
    kind: 'text',
    origin: 'customer',
    content: 'Hello',
    identityRef: '919999999999',
    providerCreatedAt: new Date(Date.now() - 1000),
  });
  if (inbound.status !== 'inserted') throw new Error('Fixture failed');
  const conversationId = inbound.conversationId;
  const note = (
    content = 'Internal note',
    clientMessageId: string = randomUUID(),
    actor: ReturnType<typeof actingAs> = actingAs(base.memberId)
  ) => ({
    conversationId,
    ...actor,
    clientMessageId,
    kind: 'text' as const,
    content,
    isPrivate: true as const,
  });
  return { ...base, conversationId, note };
}

// A second account that exists but is bound to no member.
async function addUser() {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await test.db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  return user!.id;
}

// Everything a send could leave behind, so a refusal can be shown to have written nothing.
async function writes() {
  const { db } = test;
  return {
    messages: (await db.select().from(inboxMessages)).filter((row) => row.origin === 'seller')
      .length,
    outbox: (await db.select().from(inboxOutbox)).length,
    attempts: (await db.select().from(inboxSendAttempts)).length,
  };
}

const removeMember = (memberId: string) =>
  test.db
    .update(workspaceMembers)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMembers.id, memberId));
const rebindMember = (memberId: string, userId: string) =>
  test.db.update(workspaceMembers).set({ userId }).where(eq(workspaceMembers.id, memberId));
const deleteWorkspace = (workspaceId: string) =>
  test.db
    .update(workspaces)
    .set({ status: WorkspaceStatus.DELETING })
    .where(eq(workspaces.id, workspaceId));

describe('a bound note keeps private semantics', () => {
  it('stores the note for the acting member, replays it, and never queues a provider send', async () => {
    const t = await tenant();
    const input = t.note('Call back after lunch');
    const first = await outbound.sendMessage(t.workspaceId, test.db, input);
    expect(first).toMatchObject({
      replayed: false,
      retryEligible: false,
      message: {
        isPrivate: true,
        deliveryStatus: null,
        senderMemberId: t.memberId,
        origin: 'seller',
        providerMessageId: null,
      },
    });
    const replay = await outbound.sendMessage(t.workspaceId, test.db, input);
    expect(replay).toMatchObject({ replayed: true, message: { id: first.message.id } });
    expect(await writes()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
  });
});

describe('the session actor must still be the member', () => {
  it('refuses an account that is not the user bound to the member', async () => {
    const t = await tenant();
    const stranger = await addUser();
    await expect(
      outbound.sendMessage(
        t.workspaceId,
        test.db,
        t.note('x', randomUUID(), { ...actingAs(t.memberId), actorUserId: stranger })
      )
    ).rejects.toThrow('workspace_not_found');
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it.each([
    ['a removed member', (t: Awaited<ReturnType<typeof tenant>>) => removeMember(t.memberId)],
    [
      'a member rebound to another account',
      async (t: Awaited<ReturnType<typeof tenant>>) => rebindMember(t.memberId, await addUser()),
    ],
    [
      'a workspace being deleted',
      (t: Awaited<ReturnType<typeof tenant>>) => deleteWorkspace(t.workspaceId),
    ],
  ])('refuses %s and writes nothing', async (_name, change) => {
    const t = await tenant();
    await change(t);
    await expect(outbound.sendMessage(t.workspaceId, test.db, t.note())).rejects.toThrow(
      'workspace_not_found'
    );
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it("refuses another tenant's member even with the right account", async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    await expect(
      outbound.sendMessage(
        t.workspaceId,
        test.db,
        t.note('x', randomUUID(), actingAs(other.memberId))
      )
    ).rejects.toThrow('workspace_not_found');
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it('refuses ids that are not UUIDs before querying', async () => {
    const t = await tenant();
    await expect(
      outbound.sendMessage(
        t.workspaceId,
        test.db,
        t.note('x', randomUUID(), { ...actingAs(t.memberId), actorUserId: 'user' })
      )
    ).rejects.toThrow('forbidden');
  });
});

describe('claimed permissions can only narrow the stored role', () => {
  it.each([
    ['no claimed permission', []],
    ['a claim without inbox.reply', ['inbox.read']],
  ] as [string, Permission[]][])('refuses %s', async (_name, permissions) => {
    const t = await tenant();
    await expect(
      outbound.sendMessage(
        t.workspaceId,
        test.db,
        t.note('x', randomUUID(), actingAs(t.memberId, permissions))
      )
    ).rejects.toThrow('forbidden');
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it('ignores a claim wider than the role instead of widening it', async () => {
    const t = await tenant();
    const sent = await outbound.sendMessage(
      t.workspaceId,
      test.db,
      t.note('x', randomUUID(), actingAs(t.memberId, ['inbox.reply', 'channels.manage']))
    );
    expect(sent.message.isPrivate).toBe(true);
    await test.db.transaction(async (tx) => {
      await expect(
        authorizeInboxActor(
          t.workspaceId,
          tx,
          { ...actingAs(t.memberId, ['inbox.reply', 'channels.manage']) },
          'channels.manage'
        )
      ).rejects.toThrow('forbidden');
    });
  });

  it('reads the role from the database, so a demotion is seen by the next write', async () => {
    const t = await tenant();
    await test.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, t.memberId));
    const admin = actingAs(t.memberId, ['inbox.reply', 'channels.manage']);
    await test.db.transaction(async (tx) => {
      await expect(
        authorizeInboxActor(t.workspaceId, tx, admin, 'channels.manage')
      ).resolves.toMatchObject({ role: WorkspaceRole.ADMIN });
    });
    await test.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, t.memberId));
    await test.db.transaction(async (tx) => {
      await expect(
        authorizeInboxActor(t.workspaceId, tx, admin, 'channels.manage')
      ).rejects.toThrow('forbidden');
      await expect(
        authorizeInboxActor(t.workspaceId, tx, admin, 'inbox.reply')
      ).resolves.toMatchObject({
        role: WorkspaceRole.AGENT,
      });
    });
  });

  it('waits for an uncommitted demotion and then refuses the permission it removed', async () => {
    const t = await tenant();
    await test.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, t.memberId));
    const demotion = holdTransaction(test.db, async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, t.memberId));
    });
    await demotion.ready;
    const claim = actingAs(t.memberId, ['inbox.reply', 'channels.manage']);
    const check = test.db.transaction((tx) =>
      authorizeInboxActor(t.workspaceId, tx, claim, 'channels.manage')
    );
    check.catch(() => undefined);
    try {
      await waitForBlockedSessions(test.db, 1);
    } finally {
      // Always let go, so a failed wait can never leave the held transaction blocking the next test.
      demotion.release();
      await demotion.finished;
    }
    await expect(check).rejects.toThrow('forbidden');
  });
});

describe('replays are held to the current authority and the acting account', () => {
  it('refuses a replay once the member is removed, rebound or the workspace is being deleted', async () => {
    for (const change of [
      (t: Awaited<ReturnType<typeof tenant>>) => removeMember(t.memberId),
      async (t: Awaited<ReturnType<typeof tenant>>) => rebindMember(t.memberId, await addUser()),
      (t: Awaited<ReturnType<typeof tenant>>) => deleteWorkspace(t.workspaceId),
    ]) {
      const t = await tenant();
      const input = t.note('Original');
      await outbound.sendMessage(t.workspaceId, test.db, input);
      await change(t);
      await expect(outbound.sendMessage(t.workspaceId, test.db, input)).rejects.toThrow(
        'workspace_not_found'
      );
    }
  });

  it('does not hand a note to the account that took over its member', async () => {
    const t = await tenant();
    const input = t.note('Private to the first account');
    await outbound.sendMessage(t.workspaceId, test.db, input);
    const successor = await addUser();
    await rebindMember(t.memberId, successor);
    // The old account is no longer the member; the new one is, but the key was another account's request.
    await expect(outbound.sendMessage(t.workspaceId, test.db, input)).rejects.toThrow(
      'workspace_not_found'
    );
    await expect(
      outbound.sendMessage(t.workspaceId, test.db, {
        ...input,
        actorUserId: successor,
      })
    ).rejects.toThrow('idempotency_conflict');
    expect((await writes()).messages).toBe(1);
  });
});

describe('concurrent membership changes', () => {
  // Holds the channel so a note passes its actor checks and then waits, lets a change queue behind the
  // actor locks it holds, and proves the change waits for the write instead of slipping in before the insert.
  async function changeDuringAuthorisedWrite(
    t: Awaited<ReturnType<typeof tenant>>,
    change: () => Promise<unknown>
  ) {
    const channelHold = holdTransaction(test.db, async (tx) => {
      await tx.select().from(inboxChannels).where(eq(inboxChannels.id, t.channelId)).for('update');
    });
    await channelHold.ready;
    let changed = false;
    let sending: ReturnType<typeof outbound.sendMessage> | undefined;
    let changing: Promise<void> | undefined;
    try {
      sending = outbound.sendMessage(t.workspaceId, test.db, t.note('In flight'));
      sending.catch(() => undefined);
      await waitForBlockedSessions(test.db, 1);
      changing = change().then(() => {
        changed = true;
      });
      changing.catch(() => undefined);
      await waitForBlockedSessions(test.db, 2);
      expect(changed).toBe(false);
    } finally {
      // Always let go, so a failed assertion can never leave the held transaction blocking the next test.
      channelHold.release();
      await channelHold.finished;
    }
    const sent = await sending;
    await changing;
    return sent;
  }

  it.each([
    ['removal', (t: Awaited<ReturnType<typeof tenant>>) => removeMember(t.memberId)],
    [
      'rebinding',
      async (t: Awaited<ReturnType<typeof tenant>>) => rebindMember(t.memberId, await addUser()),
    ],
    ['deletion', (t: Awaited<ReturnType<typeof tenant>>) => deleteWorkspace(t.workspaceId)],
  ])(
    'lets an authorised note finish before a %s takes effect, then refuses the next',
    async (_name, change) => {
      const t = await tenant();
      const sent = await changeDuringAuthorisedWrite(t, () => change(t));
      expect(sent.message).toMatchObject({ isPrivate: true, senderMemberId: t.memberId });
      expect(await writes()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
      await expect(outbound.sendMessage(t.workspaceId, test.db, t.note('After'))).rejects.toThrow(
        'workspace_not_found'
      );
      expect((await writes()).messages).toBe(1);
    }
  );

  type Fixture = Awaited<ReturnType<typeof tenant>>;
  type Tx = Parameters<Parameters<typeof test.db.transaction>[0]>[0];
  // Each change as it runs inside a transaction that stays open, so a note has to wait for its outcome.
  const heldChanges: [string, (tx: Tx, t: Fixture) => Promise<unknown>][] = [
    [
      'removal',
      (tx, t) =>
        tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'rebinding',
      async (tx, t) =>
        tx
          .update(workspaceMembers)
          .set({ userId: await addUser() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'deletion',
      (tx, t) =>
        tx
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, t.workspaceId)),
    ],
  ];

  it.each(heldChanges)(
    'refuses a note that waited behind an uncommitted %s and writes nothing',
    async (_name, change) => {
      const t = await tenant();
      const held = holdTransaction(test.db, async (tx) => {
        await change(tx, t);
      });
      await held.ready;
      const attempt = outbound.sendMessage(t.workspaceId, test.db, t.note('Too late'));
      attempt.catch(() => undefined);
      try {
        await waitForBlockedSessions(test.db, 1);
      } finally {
        // Always let go, so a failed wait can never leave the held transaction blocking the next test.
        held.release();
        await held.finished;
      }
      await expect(attempt).rejects.toThrow('workspace_not_found');
      expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
    }
  );

  it('takes the workspace lock before the member lock, so concurrent writers never deadlock', async () => {
    const t = await tenant();
    const sends = Array.from({ length: 6 }, (_, index) =>
      outbound.sendMessage(t.workspaceId, test.db, t.note(`Note ${index}`))
    );
    const edits = Array.from({ length: 4 }, (_, index) =>
      test.db.transaction(async (tx) => {
        // The same parent-then-child order an administrative change uses.
        await tx
          .update(workspaces)
          .set({ name: `Fixture ${index}` })
          .where(eq(workspaces.id, t.workspaceId));
        await tx
          .update(workspaceMembers)
          .set({ displayName: `Seller ${index}` })
          .where(eq(workspaceMembers.id, t.memberId));
      })
    );
    const outcomes = await Promise.allSettled([...sends, ...edits]);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toEqual([]);
    expect((await writes()).messages).toBe(6);
  });
});

describe('retrying a send is bound to the same actor', () => {
  it('refuses a removed member, an unbound account and a narrowed claim before any message is read', async () => {
    const t = await tenant();
    const messageId = randomUUID();
    const retry = (actor: ReturnType<typeof actingAs>) =>
      outbound.retryMessage(t.workspaceId, test.db, {
        conversationId: t.conversationId,
        messageId,
        ...actor,
        acknowledgeDuplicate: false,
      });
    // An authorised actor reaches the lookup, which finds no such message.
    await expect(retry(actingAs(t.memberId))).rejects.toThrow('message_not_found');
    await expect(retry(actingAs(t.memberId, ['inbox.read']))).rejects.toThrow('forbidden');
    await expect(retry({ ...actingAs(t.memberId), actorUserId: await addUser() })).rejects.toThrow(
      'workspace_not_found'
    );
    await removeMember(t.memberId);
    await expect(retry(actingAs(t.memberId))).rejects.toThrow('workspace_not_found');
  });
});

describe('HTTP: a stale or forged membership cannot write', () => {
  async function mount(
    t: Awaited<ReturnType<typeof tenant>>,
    claim: { memberId: string; role: WorkspaceRole },
    sessionUserId: string
  ) {
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db: test.db,
        outbound,
        getSessionUser: async () => ({ id: sessionUserId, name: 'Seller', role: 'user' }),
        // The middleware's answer is deliberately stale or forged; the write must not trust it.
        findMembership: async () => claim,
      })
    );
    const post = (body: unknown) =>
      app.request(
        `/api/workspaces/${t.workspaceId}/inbox/conversations/${t.conversationId}/messages`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
    const timeline = () =>
      app.request(
        `/api/workspaces/${t.workspaceId}/inbox/conversations/${t.conversationId}/timeline`
      );
    return { post, timeline };
  }

  it('answers a note with a strict private discriminator and reconciles it through the timeline', async () => {
    const t = await tenant();
    const { post, timeline } = await mount(
      t,
      { memberId: t.memberId, role: WorkspaceRole.AGENT },
      t.userId
    );
    const clientMessageId = randomUUID();
    const created = await post({ clientMessageId, text: 'Check stock', isPrivate: true });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('private, no-store');
    const body = await created.json();
    expect(body).toMatchObject({
      isPrivate: true,
      deliveryStatus: null,
      retryEligible: false,
      partialDelivery: false,
      sendAbandoned: false,
    });
    const replay = await post({ clientMessageId, text: 'Check stock', isPrivate: true });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(body);
    // The authorised timeline carries the same row, so a client can reconcile by id.
    const history = await (await timeline()).json();
    const stored = history.items.find(
      (item: { message?: { id: string } }) => item.message?.id === body.id
    );
    expect(stored.message).toMatchObject({ isPrivate: true, content: 'Check stock' });
    expect(await writes()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
  });

  it('refuses with 404 when the middleware still believes in a member that was removed', async () => {
    const t = await tenant();
    const { post } = await mount(t, { memberId: t.memberId, role: WorkspaceRole.OWNER }, t.userId);
    await removeMember(t.memberId);
    const response = await post({ clientMessageId: randomUUID(), text: 'Late', isPrivate: true });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await response.json()).error.code).toBe('workspace_not_found');
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it("refuses with 404 when the session user claims another account's member", async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    const { post } = await mount(
      t,
      { memberId: other.memberId, role: WorkspaceRole.OWNER },
      t.userId
    );
    const response = await post({ clientMessageId: randomUUID(), text: 'Hijack', isPrivate: true });
    expect(response.status).toBe(404);
    expect(await writes()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
  });

  it('refuses with 404 for an account that is not the member and with 409 for a reused key by a successor', async () => {
    const t = await tenant();
    const clientMessageId = randomUUID();
    const first = await mount(t, { memberId: t.memberId, role: WorkspaceRole.AGENT }, t.userId);
    expect((await first.post({ clientMessageId, text: 'Mine', isPrivate: true })).status).toBe(201);
    const successor = await addUser();
    await rebindMember(t.memberId, successor);
    const former = await mount(t, { memberId: t.memberId, role: WorkspaceRole.AGENT }, t.userId);
    expect((await former.post({ clientMessageId, text: 'Mine', isPrivate: true })).status).toBe(
      404
    );
    const next = await mount(t, { memberId: t.memberId, role: WorkspaceRole.AGENT }, successor);
    const conflict = await next.post({ clientMessageId, text: 'Mine', isPrivate: true });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_conflict');
    expect((await writes()).messages).toBe(1);
  });
});

describe('marking a thread read is bound to the same actor', () => {
  type Fixture = Awaited<ReturnType<typeof tenant>>;
  const readBy = (t: Fixture, actor: ReturnType<typeof actingAs> = actingAs(t.memberId)) =>
    command(t.workspaceId, test.db, actor.memberId, t.conversationId, 'read', undefined, {
      actorUserId: actor.actorUserId,
      permissions: actor.permissions,
    });
  const readRows = () => test.db.select().from(inboxConversationReads);

  it('moves the read cursor for the bound member and refuses a call without a session actor', async () => {
    const t = await tenant();
    await readBy(t);
    expect(await readRows()).toHaveLength(1);
    await expect(
      command(
        t.workspaceId,
        test.db,
        t.memberId,
        t.conversationId,
        'read',
        undefined,
        undefined as never
      )
    ).rejects.toThrow('forbidden');
    await expect(
      command(
        t.workspaceId,
        test.db,
        t.memberId,
        t.conversationId,
        'arrival',
        undefined,
        undefined as never
      )
    ).rejects.toThrow('forbidden');
  });

  it.each([
    ['a removed member', (t: Fixture) => removeMember(t.memberId)],
    [
      'a member rebound to another account',
      async (t: Fixture) => rebindMember(t.memberId, await addUser()),
    ],
    ['a workspace being deleted', (t: Fixture) => deleteWorkspace(t.workspaceId)],
  ])('refuses %s and records no read', async (_name, change) => {
    const t = await tenant();
    await change(t);
    await expect(readBy(t)).rejects.toThrow('workspace_not_found');
    expect(await readRows()).toHaveLength(0);
  });

  it('refuses an account that is not bound to the member, another tenant and a narrowed claim', async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    await expect(
      readBy(t, { ...actingAs(t.memberId), actorUserId: await addUser() })
    ).rejects.toThrow('workspace_not_found');
    await expect(readBy(t, actingAs(other.memberId))).rejects.toThrow('workspace_not_found');
    await expect(readBy(t, actingAs(t.memberId, ['inbox.read']))).rejects.toThrow('forbidden');
    await expect(readBy(t, { ...actingAs(t.memberId), actorUserId: 'user' })).rejects.toThrow(
      'forbidden'
    );
    expect(await readRows()).toHaveLength(0);
  });

  it.each([
    [
      'removal',
      (tx: Parameters<Parameters<typeof test.db.transaction>[0]>[0], t: Fixture) =>
        tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'rebinding',
      async (tx: Parameters<Parameters<typeof test.db.transaction>[0]>[0], t: Fixture) =>
        tx
          .update(workspaceMembers)
          .set({ userId: await addUser() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
  ])('waits behind an uncommitted %s and then refuses the read', async (_name, change) => {
    const t = await tenant();
    const held = holdTransaction(test.db, async (tx) => {
      await change(tx, t);
    });
    await held.ready;
    const attempt = readBy(t);
    attempt.catch(() => undefined);
    try {
      await waitForBlockedSessions(test.db, 1);
    } finally {
      held.release();
      await held.finished;
    }
    await expect(attempt).rejects.toThrow('workspace_not_found');
    expect(await readRows()).toHaveLength(0);
  });

  it('waits behind an uncommitted role change and then reads under the role it committed', async () => {
    const t = await tenant();
    const held = holdTransaction(test.db, async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.MODERATOR })
        .where(eq(workspaceMembers.id, t.memberId));
    });
    await held.ready;
    const attempt = readBy(t);
    attempt.catch(() => undefined);
    try {
      await waitForBlockedSessions(test.db, 1);
    } finally {
      held.release();
      await held.finished;
    }
    // Every role holds inbox.reply today, so the read still succeeds; it only proves the write saw the committed row.
    await attempt;
    expect(await readRows()).toHaveLength(1);
  });

  it('lets an authorised read finish before a removal takes effect, then refuses the next', async () => {
    const t = await tenant();
    const threadHold = holdTransaction(test.db, async (tx) => {
      await tx
        .select()
        .from(inboxConversations)
        .where(eq(inboxConversations.id, t.conversationId))
        .for('update');
    });
    await threadHold.ready;
    let removed = false;
    let reading: Promise<void> | undefined;
    let removing: Promise<void> | undefined;
    try {
      reading = readBy(t);
      reading.catch(() => undefined);
      await waitForBlockedSessions(test.db, 1);
      removing = Promise.resolve(removeMember(t.memberId)).then(() => {
        removed = true;
      });
      removing.catch(() => undefined);
      await waitForBlockedSessions(test.db, 2);
      expect(removed).toBe(false);
    } finally {
      threadHold.release();
      await threadHold.finished;
    }
    await reading;
    await removing;
    expect(await readRows()).toHaveLength(1);
    await expect(readBy(t)).rejects.toThrow('workspace_not_found');
  });

  it('HTTP: refuses a stale middleware member and an unbound session user', async () => {
    const t = await tenant();
    const [message] = await test.db
      .select()
      .from(inboxMessages)
      .where(eq(inboxMessages.conversationId, t.conversationId));
    const mountAs = (sessionUserId: string) =>
      new Hono().route(
        '/',
        createInboxRoutes({
          db: test.db,
          outbound,
          getSessionUser: async () => ({ id: sessionUserId, name: 'Seller', role: 'user' }),
          findMembership: async () => ({ memberId: t.memberId, role: WorkspaceRole.OWNER }),
        })
      );
    const post = (app: Hono, source: 'open' | 'arrival') =>
      app.request(`/api/workspaces/${t.workspaceId}/inbox/conversations/${t.conversationId}/read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, throughMessageId: message!.id }),
      });
    const ok = await post(mountAs(t.userId), 'open');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect((await post(mountAs(await addUser()), 'arrival')).status).toBe(404);
    expect(await readRows()).toHaveLength(1);
    await removeMember(t.memberId);
    const stale = await post(mountAs(t.userId), 'open');
    expect(stale.status).toBe(404);
    expect((await stale.json()).error.code).toBe('workspace_not_found');
  });
});
