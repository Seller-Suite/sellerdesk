import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus, type Permission } from '@repo/contracts';
import {
  inboxConversations,
  inboxMessages,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { and, count, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { assignConversation, readAssignment } from '../../src/modules/inboxAssignment/assignment';
import { createInboxAssignmentRoutes } from '../../src/modules/inboxAssignment/routes';
import { addConversation, addMember } from '../utils/assignmentFixtures';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const JSON_HEADERS = { 'content-type': 'application/json' };
const NO_STORE = 'private, no-store';

describe('Conversation assignment over HTTP and Postgres', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  // Builds one synthetic workspace with an acting agent, mounts the inbox and assignment routers in application order, and returns request helpers.
  // `afterMembership` runs after the route has resolved its membership snapshot, which is how a race between authentication and the write is staged.
  async function fixture(actorRole = WorkspaceRole.AGENT) {
    const { db } = test;
    const tenant = await inboxTenant(db);
    const { workspaceId, channelId, userId } = tenant;
    let actorMemberId = tenant.memberId;
    let afterMembership: (() => Promise<void>) | undefined;
    await db
      .update(workspaceMembers)
      .set({ role: actorRole })
      .where(eq(workspaceMembers.id, actorMemberId));
    const conversationId = await addConversation(db, workspaceId, channelId);
    const onChange = jest.fn();
    const sessionUser = async () => ({ id: userId, name: 'Seller', role: 'user' });
    const findMembership = async (id: string) => {
      const membership = id === workspaceId ? { memberId: actorMemberId, role: actorRole } : null;
      await afterMembership?.();
      return membership;
    };
    const app = new Hono()
      .route(
        '/',
        createInboxRoutes({
          db,
          outbound: createOutbound(true),
          getSessionUser: sessionUser,
          findMembership,
        })
      )
      .route(
        '/',
        createInboxAssignmentRoutes({
          db,
          getSessionUser: sessionUser,
          findMembership,
          onChange,
        })
      );
    const base = '/api/workspaces/' + workspaceId + '/inbox';
    const thread = base + '/conversations/' + conversationId;
    const assign = async (
      assigneeMemberId: string | null,
      expectedAssignmentRevision: number,
      path = thread
    ) =>
      app.request(path + '/assignee', {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ assigneeMemberId, expectedAssignmentRevision }),
      });
    const read = async (path = thread) => (await app.request(path + '/assignment')).json();
    return {
      app,
      base,
      thread,
      workspaceId,
      channelId,
      conversationId,
      userId,
      onChange,
      assign,
      read,
      actor: () => actorMemberId,
      actAs: (memberId: string) => {
        actorMemberId = memberId;
      },
      raceAfterMembership: (mutation: () => Promise<void>) => {
        afterMembership = mutation;
      },
    };
  }

  // Inserts a synthetic account that no member row belongs to yet.
  async function addAccount() {
    const token = randomUUID().replaceAll('-', '').slice(0, 16);
    const [user] = await test.db
      .insert(users)
      .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
      .returning();
    return user!.id;
  }

  it('assigns, reads, replays and unassigns, moving the revision only when the handler changes', async () => {
    const { app, thread, workspaceId, assign, read, onChange, actor } = await fixture();
    const teammate = await addMember(test.db, workspaceId, { role: WorkspaceRole.MODERATOR });
    const before = await read();
    expect(before).toEqual({
      conversationId: expect.any(String),
      assigneeMemberId: null,
      assignmentRevision: 0,
    });

    const first = await assign(teammate, 0);
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe(NO_STORE);
    const assigned = await first.json();
    expect(assigned).toEqual({
      conversationId: before.conversationId,
      assigneeMemberId: teammate,
      assignmentRevision: 1,
      changed: true,
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      workspaceId,
      conversationId: before.conversationId,
      actorMemberId: actor(),
      assigneeMemberId: teammate,
      previousAssigneeMemberId: null,
    });

    // A retry after a lost response reaches the requested state without another write.
    const replay = await (await assign(teammate, 0)).json();
    expect(replay).toEqual({ ...assigned, changed: false });
    expect(onChange).toHaveBeenCalledTimes(1);

    expect(await read()).toEqual({
      conversationId: before.conversationId,
      assigneeMemberId: teammate,
      assignmentRevision: 1,
    });
    expect((await app.request(thread)).status).toBe(200);

    const cleared = await (await assign(null, 1)).json();
    expect(cleared).toMatchObject({ assigneeMemberId: null, changed: true, assignmentRevision: 2 });
    const alreadyClear = await (await assign(null, 2)).json();
    expect(alreadyClear).toMatchObject({ changed: false, assignmentRevision: 2 });
  });

  it('attests the actual actor, protects the minimal roster, and retains the existing CAS', async () => {
    const { app, thread, workspaceId, conversationId, actor, onChange } = await fixture();
    const teammate = await addMember(test.db, workspaceId, { role: WorkspaceRole.MODERATOR });
    const request = (suffix: string, body: object, method = 'POST', base = thread) =>
      app.request(`${base}/${suffix}`, {
        method,
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
    const proof = { expectedMemberId: actor() };
    const wrong = await request('assignment/actor-bound', { expectedMemberId: teammate });
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(
      (await request('assignment/actor-bound', { ...proof, userId: randomUUID() })).status
    ).toBe(422);
    const read = await request('assignment/actor-bound', proof);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      workspaceId,
      memberId: actor(),
      assignment: {
        conversationId,
        assigneeMemberId: null,
        assignmentRevision: 0,
      },
    });
    const foreign = await inboxTenant(test.db);
    const foreignConversation = await addConversation(
      test.db,
      foreign.workspaceId,
      foreign.channelId
    );
    const foreignThread = thread.replace(conversationId, foreignConversation);
    expect(
      (await request('assignment/actor-bound-members', proof, 'POST', foreignThread)).status
    ).toBe(404);
    const roster = await request('assignment/actor-bound-members', proof);
    expect(roster.status).toBe(200);
    const members = await roster.json();
    expect(members).toEqual({
      workspaceId,
      memberId: actor(),
      conversationId,
      members: expect.arrayContaining([
        {
          id: actor(),
          displayName: expect.any(String),
          role: WorkspaceRole.AGENT,
          joinedAt: expect.any(String),
        },
        {
          id: teammate,
          displayName: expect.any(String),
          role: WorkspaceRole.MODERATOR,
          joinedAt: expect.any(String),
        },
      ]),
    });
    for (const member of members.members)
      expect(Object.keys(member).sort()).toEqual(['displayName', 'id', 'joinedAt', 'role']);
    const input = { ...proof, assigneeMemberId: teammate, expectedAssignmentRevision: 0 };
    const changed = await request('assignee/actor-bound', input, 'PUT');
    expect(changed.status).toBe(200);
    const result = {
      conversationId,
      assigneeMemberId: teammate,
      assignmentRevision: 1,
      changed: true,
    };
    expect(await changed.json()).toEqual({ workspaceId, memberId: actor(), result });
    expect(await (await request('assignee/actor-bound', input, 'PUT')).json()).toEqual({
      workspaceId,
      memberId: actor(),
      result: { ...result, changed: false },
    });
    expect(
      (await request('assignee/actor-bound', { ...input, assigneeMemberId: null }, 'PUT')).status
    ).toBe(409);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('withholds a completed change when the actor membership is retired after commit', async () => {
    const { app, thread, actor, actAs, onChange, workspaceId } = await fixture();
    const teammate = await addMember(test.db, workspaceId);
    const original = actor();
    onChange.mockImplementationOnce(() => actAs(teammate));
    const response = await app.request(`${thread}/assignee/actor-bound`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        expectedMemberId: original,
        assigneeMemberId: teammate,
        expectedAssignmentRevision: 0,
      }),
    });
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(onChange).toHaveBeenCalledTimes(1);
    actAs(original);
    const read = await app.request(`${thread}/assignment/actor-bound`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ expectedMemberId: original }),
    });
    expect(await read.json()).toMatchObject({
      assignment: { assigneeMemberId: teammate, assignmentRevision: 1 },
    });
  });

  it('lets an actor assign the conversation to themselves', async () => {
    const { assign, read, actor } = await fixture();
    expect((await assign(actor(), 0)).status).toBe(200);
    expect(await read()).toMatchObject({ assigneeMemberId: actor() });
  });

  it('refuses a stale view with a conflict and leaves the assignee unchanged', async () => {
    const { assign, read, workspaceId } = await fixture();
    const first = await addMember(test.db, workspaceId);
    const second = await addMember(test.db, workspaceId);
    expect((await assign(first, 0)).status).toBe(200);
    const current = await read();

    const stale = await assign(second, 0);
    expect(stale.status).toBe(409);
    expect(stale.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(await stale.json()).toEqual({
      error: {
        code: 'assignment_conflict',
        message: expect.any(String),
        details: { currentRevision: current.assignmentRevision },
      },
    });
    expect((await assign(null, 0)).status).toBe(409);
    expect(await read()).toEqual(current);
  });

  it('refuses a stale update after the handler went A to B to A, and treats exact replays as no-ops', async () => {
    const { assign, read, workspaceId, onChange } = await fixture();
    const a = await addMember(test.db, workspaceId);
    const b = await addMember(test.db, workspaceId);
    const c = await addMember(test.db, workspaceId);
    // The caller's view: handler is nobody at revision 0, then somebody sees A at revision 1.
    expect((await assign(a, 0)).status).toBe(200);
    const viewOfA = await read();
    expect(viewOfA).toMatchObject({ assigneeMemberId: a, assignmentRevision: 1 });
    // Meanwhile the handler moves to B and back to A: the same id, but two revisions later.
    expect((await assign(b, 1)).status).toBe(200);
    expect((await assign(a, 2)).status).toBe(200);
    const now = await read();
    expect(now).toMatchObject({ assigneeMemberId: a, assignmentRevision: 3 });
    onChange.mockClear();

    // The old view (A at revision 1) must not be able to move the conversation to C or clear it.
    const toC = await assign(c, viewOfA.assignmentRevision);
    expect(toC.status).toBe(409);
    expect((await toC.json()).error.details).toEqual({ currentRevision: 3 });
    expect((await assign(null, viewOfA.assignmentRevision)).status).toBe(409);
    expect(await read()).toEqual(now);
    expect(onChange).not.toHaveBeenCalled();

    // Asking for the state that already holds succeeds without a write, even from the old view and for an exact replay.
    const stillA = await (await assign(a, viewOfA.assignmentRevision)).json();
    expect(stillA).toMatchObject({ assigneeMemberId: a, assignmentRevision: 3, changed: false });
    const replayOfLastWrite = await (await assign(a, 2)).json();
    expect(replayOfLastWrite).toMatchObject({ assignmentRevision: 3, changed: false });
    expect(await read()).toEqual(now);
    expect(onChange).not.toHaveBeenCalled();

    // The current view still works.
    const next = await (await assign(c, 3)).json();
    expect(next).toMatchObject({ assigneeMemberId: c, assignmentRevision: 4, changed: true });
  });

  it.each([
    [
      'a removed member',
      async (db: TestDatabase['db'], ws: string) => addMember(db, ws, { removed: true }),
    ],
    [
      'a member of another workspace',
      async (db: TestDatabase['db']) => {
        const other = await inboxTenant(db);
        return other.memberId;
      },
    ],
    ['an unknown member id', async () => '0b2f6f6e-6a52-4c58-9d6f-6c9b8d1a3e55'],
  ])('refuses %s as the assignee without writing', async (_label, makeTarget) => {
    const { assign, read, workspaceId, onChange } = await fixture();
    const before = await read();
    const response = await assign(await makeTarget(test.db, workspaceId), 0);
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('assignee_unavailable');
    expect(await read()).toEqual(before);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('allows unassigning a conversation whose assignee has since left', async () => {
    const { assign, read, workspaceId, conversationId } = await fixture();
    const leaver = await addMember(test.db, workspaceId);
    expect((await assign(leaver, 0)).status).toBe(200);
    await test.db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, leaver));
    expect(await read()).toMatchObject({ conversationId, assigneeMemberId: leaver });
    // Re-assigning the departed member is refused only when something would change; clearing them is allowed.
    expect((await assign(null, 1)).status).toBe(200);
    expect((await assign(leaver, 2)).status).toBe(422);
  });

  it('rejects invalid bodies, role fields and non-JSON content without changing anything', async () => {
    const { app, thread, read } = await fixture();
    const before = await read();
    const put = (body: string, headers: Record<string, string> = JSON_HEADERS) =>
      app.request(thread + '/assignee', { method: 'PUT', headers, body });
    expect((await put('{"assigneeMemberId":"me","expectedAssignmentRevision":0}')).status).toBe(
      422
    );
    expect((await put('{"assigneeMemberId":null}')).status).toBe(422);
    expect((await put('{"assigneeMemberId":null,"expectedAssigneeMemberId":null}')).status).toBe(
      422
    );
    expect((await put('{"assigneeMemberId":null,"expectedAssignmentRevision":-1}')).status).toBe(
      422
    );
    expect(
      (
        await put(
          '{"assigneeMemberId":null,"expectedAssignmentRevision":0,"role":"owner","status":"resolved"}'
        )
      ).status
    ).toBe(422);
    expect((await put('{')).status).toBe(400);
    expect((await put('{}', { 'content-type': 'text/plain' })).status).toBe(422);
    expect(await read()).toEqual(before);
  });

  it('hides foreign conversations, foreign workspaces and malformed ids, all privately', async () => {
    const mine = await fixture();
    const other = await fixture();
    const teammate = await addMember(test.db, mine.workspaceId);
    // Another workspace's conversation, addressed through my workspace, is not found.
    const crossPath = mine.base + '/conversations/' + other.conversationId;
    const crossPut = await mine.assign(teammate, 0, crossPath);
    expect(crossPut.status).toBe(404);
    expect(crossPut.headers.get('Cache-Control')).toBe(NO_STORE);
    expect((await mine.app.request(crossPath + '/assignment')).status).toBe(404);
    expect(await other.read()).toMatchObject({ assigneeMemberId: null });
    // A workspace the caller does not belong to is indistinguishable from a missing one.
    const foreignResponse = await mine.app.request(other.thread + '/assignment');
    expect(foreignResponse.status).toBe(404);
    expect(foreignResponse.headers.get('Cache-Control')).toBe(NO_STORE);
    expect((await foreignResponse.json()).error.code).toBe('workspace_not_found');
    expect((await mine.assign(null, 0, mine.base + '/conversations/not-a-uuid')).status).toBe(404);
  });

  describe('authorization races between authentication and the database', () => {
    const races: [string, (ctx: Awaited<ReturnType<typeof fixture>>) => Promise<void>][] = [
      [
        'the member row is rebound to another account',
        async ({ actor }) => {
          const otherAccount = await addAccount();
          await test.db
            .update(workspaceMembers)
            .set({ userId: otherAccount })
            .where(eq(workspaceMembers.id, actor()));
        },
      ],
      [
        'the member is removed',
        async ({ actor }) => {
          await test.db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, actor()));
        },
      ],
      [
        'the workspace starts deleting',
        async ({ workspaceId }) => {
          await test.db
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, workspaceId));
        },
      ],
    ];

    it.each(races)('refuses a write and a read, privately, when %s', async (_label, mutate) => {
      const context = await fixture();
      const { assign, app, thread, workspaceId, raceAfterMembership, onChange } = context;
      const teammate = await addMember(test.db, workspaceId);
      const before = await test.db
        .select({
          assigneeMemberId: inboxConversations.assigneeMemberId,
          revision: inboxConversations.assignmentRevision,
        })
        .from(inboxConversations)
        .where(eq(inboxConversations.id, context.conversationId));
      raceAfterMembership(() => mutate(context));

      const write = await assign(teammate, 0);
      expect(write.status).toBe(403);
      expect(write.headers.get('Cache-Control')).toBe(NO_STORE);
      expect((await write.json()).error.code).toBe('forbidden');
      const read = await app.request(thread + '/assignment');
      expect(read.status).toBe(403);
      expect(read.headers.get('Cache-Control')).toBe(NO_STORE);
      expect(onChange).not.toHaveBeenCalled();
      const after = await test.db
        .select({
          assigneeMemberId: inboxConversations.assigneeMemberId,
          revision: inboxConversations.assignmentRevision,
        })
        .from(inboxConversations)
        .where(eq(inboxConversations.id, context.conversationId));
      expect(after).toEqual(before);
    });

    it('refuses an actor that is a real member for a different account than the session user', async () => {
      const { assign, actAs, actor, read, workspaceId } = await fixture();
      const original = actor();
      const colleague = await addMember(test.db, workspaceId);
      const teammate = await addMember(test.db, workspaceId);
      const before = await read();
      actAs(colleague);
      const response = await assign(teammate, 0);
      expect(response.status).toBe(403);
      actAs(original);
      expect(await read()).toEqual(before);
    });

    it('refuses an actor whose membership ended before the request was authenticated', async () => {
      const { assign, read, actAs, actor, workspaceId } = await fixture();
      const original = actor();
      const leaver = await addMember(test.db, workspaceId, { removed: true });
      const teammate = await addMember(test.db, workspaceId);
      const before = await read();
      actAs(leaver);
      const response = await assign(teammate, 0);
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden');
      actAs(original);
      expect(await read()).toEqual(before);
    });
  });

  describe('claimed permissions intersect the stored role', () => {
    it('refuses a read without inbox.read and a write without inbox.reply, and allows the full claim', async () => {
      const { workspaceId, conversationId, userId, actor } = await fixture();
      const teammate = await addMember(test.db, workspaceId);
      const actorBase = { userId, memberId: actor(), conversationId };
      const claimed = (...permissions: Permission[]) => ({
        ...actorBase,
        claimedPermissions: permissions,
      });
      await expect(
        readAssignment(workspaceId, test.db, claimed('inbox.reply'))
      ).rejects.toMatchObject({ code: 'actor_unavailable' });
      await expect(readAssignment(workspaceId, test.db, claimed())).rejects.toMatchObject({
        code: 'actor_unavailable',
      });
      await expect(
        assignConversation(workspaceId, test.db, {
          ...claimed('inbox.read'),
          assigneeMemberId: teammate,
          expectedAssignmentRevision: 0,
        })
      ).rejects.toMatchObject({ code: 'actor_unavailable' });
      await expect(
        readAssignment(workspaceId, test.db, claimed('inbox.read'))
      ).resolves.toMatchObject({ assigneeMemberId: null, assignmentRevision: 0 });
      const done = await assignConversation(workspaceId, test.db, {
        ...claimed('inbox.read', 'inbox.reply'),
        assigneeMemberId: teammate,
        expectedAssignmentRevision: 0,
      });
      expect(done.result).toMatchObject({ changed: true, assignmentRevision: 1 });
    });
  });

  describe('locks held by concurrent membership and workspace changes', () => {
    // Holds one transaction open after it ran `change`, runs `request` meanwhile, and returns whether the request was still waiting.
    async function holdChangeWhile<T>(
      change: (
        tx: Parameters<Parameters<TestDatabase['db']['transaction']>[0]>[0]
      ) => Promise<void>,
      request: () => Promise<T>
    ) {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started: () => void = () => undefined;
      const lockTaken = new Promise<void>((resolve) => {
        started = resolve;
      });
      const changing = test.db.transaction(async (tx) => {
        await change(tx);
        started();
        await held;
      });
      await lockTaken;
      let settled = false;
      const pending = request().then((response) => {
        settled = true;
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const waited = !settled;
      release();
      await changing;
      return { waited, response: await pending };
    }

    it('waits for an in-flight membership removal instead of assigning a leaver', async () => {
      const { assign, read, workspaceId } = await fixture();
      const target = await addMember(test.db, workspaceId);
      const before = await read();
      const { waited, response } = await holdChangeWhile(
        async (tx) => {
          await tx
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, target));
        },
        () => assign(target, 0)
      );
      expect(waited).toBe(true);
      expect(response.status).toBe(422);
      expect(await read()).toEqual(before);
    });

    it('waits for the actor’s own in-flight removal and then refuses the write', async () => {
      const { assign, read, workspaceId, actor } = await fixture();
      const teammate = await addMember(test.db, workspaceId);
      const before = await read();
      const { waited, response } = await holdChangeWhile(
        async (tx) => {
          await tx
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, actor()));
        },
        () => assign(teammate, 0)
      );
      expect(waited).toBe(true);
      expect(response.status).toBe(403);
      const stored = await test.db
        .select({ assigneeMemberId: inboxConversations.assigneeMemberId })
        .from(inboxConversations);
      expect(stored.filter((row) => row.assigneeMemberId === teammate)).toHaveLength(0);
      expect(before.assigneeMemberId).toBeNull();
    });

    it('waits for an in-flight role change on the actor and then acts on the fresh role', async () => {
      // No stock role lacks inbox.reply or inbox.read, so a role change cannot refuse here; this proves the actor row is
      // locked and re-read after the wait, and the claimed-permission intersection above proves the refusal side.
      const { assign, read, workspaceId, actor } = await fixture();
      const teammate = await addMember(test.db, workspaceId);
      const { waited, response } = await holdChangeWhile(
        async (tx) => {
          await tx
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.ADMIN })
            .where(eq(workspaceMembers.id, actor()));
        },
        () => assign(teammate, 0)
      );
      expect(waited).toBe(true);
      expect(response.status).toBe(200);
      expect(await read()).toMatchObject({ assigneeMemberId: teammate, assignmentRevision: 1 });
    });

    it('waits for an in-flight workspace deletion and then refuses the write', async () => {
      const { assign, workspaceId, conversationId } = await fixture();
      const teammate = await addMember(test.db, workspaceId);
      const { waited, response } = await holdChangeWhile(
        async (tx) => {
          await tx
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, workspaceId));
        },
        () => assign(teammate, 0)
      );
      expect(waited).toBe(true);
      expect(response.status).toBe(403);
      const [row] = await test.db
        .select({
          assigneeMemberId: inboxConversations.assigneeMemberId,
          revision: inboxConversations.assignmentRevision,
        })
        .from(inboxConversations)
        .where(eq(inboxConversations.id, conversationId));
      expect(row).toEqual({ assigneeMemberId: null, revision: 0 });
    });
  });

  it('serializes concurrent changes from the same view: exactly one wins and the rest conflict', async () => {
    const { assign, read, workspaceId } = await fixture();
    const candidates = await Promise.all(
      Array.from({ length: 6 }, () => addMember(test.db, workspaceId))
    );
    const results = await Promise.all(candidates.map((id) => assign(id, 0)));
    const statuses = results.map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409, 409]);
    const winnerIndex = results.findIndex((response) => response.status === 200);
    const stored = await read();
    expect(stored.assigneeMemberId).toBe(candidates[winnerIndex]);
    expect(stored.assignmentRevision).toBe(1);
  });

  it('applies identical concurrent requests once', async () => {
    const { assign, read, workspaceId } = await fixture();
    const teammate = await addMember(test.db, workspaceId);
    const bodies = await Promise.all(
      Array.from({ length: 4 }, async () => (await assign(teammate, 0)).json())
    );
    expect(bodies.filter((body) => body.changed)).toHaveLength(1);
    expect(await read()).toMatchObject({ assigneeMemberId: teammate, assignmentRevision: 1 });
  });

  it('touches only the assignee, never messages, status, flags or the preview', async () => {
    const { assign, workspaceId, conversationId, app, thread, read } = await fixture();
    const teammate = await addMember(test.db, workspaceId);
    const snapshot = async () => {
      const [row] = await test.db
        .select()
        .from(inboxConversations)
        .where(eq(inboxConversations.id, conversationId));
      const [messages] = await test.db
        .select({ total: count() })
        .from(inboxMessages)
        .where(
          and(
            eq(inboxMessages.workspaceId, workspaceId),
            eq(inboxMessages.conversationId, conversationId)
          )
        );
      const {
        assigneeMemberId: _assignee,
        assignmentRevision: _revision,
        version: _version,
        updatedAt: _updated,
        ...rest
      } = row!;
      return { rest, messages: messages!.total };
    };
    const before = await snapshot();
    expect((await assign(teammate, 0)).status).toBe(200);
    expect(await snapshot()).toEqual(before);

    // Neighbouring inbox commands keep working, keep the assignee and leave the revision alone.
    const resolved = await app.request(thread + '/status', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ status: 'resolved' }),
    });
    expect(resolved.status).toBe(200);
    const detail = await (await app.request(thread)).json();
    expect(detail).toMatchObject({ status: 'resolved' });
    expect(await read()).toMatchObject({ assigneeMemberId: teammate, assignmentRevision: 1 });
  });

  it('keeps the assignee and the revision when a new customer message arrives', async () => {
    const { assign, read, workspaceId, conversationId, channelId } = await fixture();
    const teammate = await addMember(test.db, workspaceId);
    expect((await assign(teammate, 0)).status).toBe(200);
    const assigned = await read();
    await addConversation(test.db, workspaceId, channelId, '919000000001');
    const after = await read();
    expect(after).toEqual({ ...assigned, conversationId });
    // A caller that saw the revision before the message can still act on it.
    expect((await assign(null, assigned.assignmentRevision)).status).toBe(200);
  });

  it('shares one lock order with the inbox commands so interleaved work does not deadlock', async () => {
    const { assign, app, thread, workspaceId, read } = await fixture();
    const teammate = await addMember(test.db, workspaceId);
    const other = await addMember(test.db, workspaceId);
    const post = (path: string, body: unknown) =>
      app.request(thread + path, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
    const results = await Promise.all([
      assign(teammate, 0),
      post('/status', { status: 'resolved' }),
      post('/status', { status: 'open' }),
      assign(other, 0),
      post('/unread', {}),
    ]);
    const statuses = results.map((response) => response.status);
    expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);
    expect(statuses.filter((status) => status === 409)).toHaveLength(1);
    const stored = await read();
    expect([teammate, other]).toContain(stored.assigneeMemberId);
    expect(stored.assignmentRevision).toBe(1);
  });
});
