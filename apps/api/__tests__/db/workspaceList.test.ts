import { randomUUID } from 'node:crypto';

import {
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
  type WorkspaceListItem,
} from '@repo/contracts';
import { users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { requireAuth } from '../../src/middleware/requireAuth';
import type { AuthContext, SessionUser } from '../../src/middleware/types';
import { createWorkspaceListHandler } from '../../src/modules/workspaces/list/handler';
import {
  listWorkspacesForUser,
  WorkspaceListActorGoneError,
} from '../../src/modules/workspaces/list/listWorkspaces';
import {
  addSyntheticMember,
  createSyntheticWorkspace,
  type SyntheticMember,
} from '../utils/memberFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction } from '../utils/transactionHolders';

describe('workspace list (real Postgres)', () => {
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

  /** Adds an existing synthetic user to another workspace with the given role and join time. */
  async function joinWorkspace(
    userId: string,
    workspaceId: string,
    role: WorkspaceRole,
    joinedAt = new Date()
  ) {
    const [member] = await test.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role, displayName: 'Synthetic member', joinedAt })
      .returning({ id: workspaceMembers.id });
    return member!.id;
  }

  /** Inserts a synthetic user with no membership anywhere. */
  async function addLoneUser() {
    const token = randomUUID().replaceAll('-', '').slice(0, 16);
    const [user] = await test.db
      .insert(users)
      .values({ email: `${token}@example.test`, name: 'Lone', username: `u_${token}` })
      .returning({ id: users.id });
    return user!.id;
  }

  /** The list as the session of this user would read it. */
  const listFor = (member: Pick<SyntheticMember, 'userId'>) =>
    listWorkspacesForUser(test.db, member.userId);

  describe('listWorkspacesForUser', () => {
    it('lists only the caller’s memberships, each with the caller’s own role and permissions', async () => {
      const shared = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, shared, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(test.db, shared, WorkspaceRole.AGENT);
      const second = await createSyntheticWorkspace(test.db);
      await joinWorkspace(agent.userId, second, WorkspaceRole.OWNER);
      const elsewhere = await createSyntheticWorkspace(test.db);
      await addSyntheticMember(test.db, elsewhere, WorkspaceRole.OWNER);

      const ownerList = await listFor(owner);
      const agentList = await listFor(agent);

      expect(ownerList.map(({ id, role }) => [id, role])).toEqual([[shared, WorkspaceRole.OWNER]]);
      expect(agentList.map(({ id, role }) => [id, role]).sort()).toEqual(
        [
          [shared, WorkspaceRole.AGENT],
          [second, WorkspaceRole.OWNER],
        ].sort()
      );
      for (const item of [...ownerList, ...agentList]) {
        expect(item.permissions).toEqual(permissionsForRole(item.role));
      }
    });

    it('releases nothing but the workspace fields, the role and the permissions', async () => {
      const workspaceId = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.OWNER);

      const [item] = await listFor(owner);

      expect(Object.keys(item!).sort()).toEqual(['id', 'name', 'permissions', 'role', 'timezone']);
    });

    it('lists the oldest membership first and breaks ties by workspace id', async () => {
      const first = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, first, WorkspaceRole.OWNER);
      await test.db
        .update(workspaceMembers)
        .set({ joinedAt: new Date('2026-01-03T00:00:00Z') })
        .where(eq(workspaceMembers.userId, owner.userId));
      const earlier = await createSyntheticWorkspace(test.db);
      await joinWorkspace(
        owner.userId,
        earlier,
        WorkspaceRole.ADMIN,
        new Date('2026-01-01T00:00:00Z')
      );

      const list = await listFor(owner);

      expect(list.map(({ id }) => id)).toEqual([earlier, first]);
    });

    it('stops listing a workspace once the member is removed or the workspace is deleting', async () => {
      const removedFrom = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, removedFrom, WorkspaceRole.OWNER);
      const deleting = await createSyntheticWorkspace(test.db);
      await joinWorkspace(owner.userId, deleting, WorkspaceRole.OWNER);
      const kept = await createSyntheticWorkspace(test.db);
      await joinWorkspace(owner.userId, kept, WorkspaceRole.AGENT);
      await test.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, owner.memberId));
      await test.db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, deleting));

      const list = await listFor(owner);

      expect(list.map(({ id }) => id)).toEqual([kept]);
    });

    it('returns an empty list for a real account with no workspace', async () => {
      const userId = await addLoneUser();

      await expect(listWorkspacesForUser(test.db, userId)).resolves.toEqual([]);
    });

    it('refuses an account that does not exist, or an id that is not a user id, instead of listing nothing', async () => {
      await expect(listWorkspacesForUser(test.db, randomUUID())).rejects.toBeInstanceOf(
        WorkspaceListActorGoneError
      );
      await expect(listWorkspacesForUser(test.db, 'not-a-user-id')).rejects.toBeInstanceOf(
        WorkspaceListActorGoneError
      );
      await expect(listWorkspacesForUser(test.db, '')).rejects.toBeInstanceOf(
        WorkspaceListActorGoneError
      );
    });

    it('reads in one read-only repeatable-read snapshot', async () => {
      const workspaceId = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.OWNER);
      const spy = jest.spyOn(test.db, 'transaction');
      try {
        await listFor(owner);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]![1]).toEqual({
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        });
      } finally {
        spy.mockRestore();
      }
    });

    it('does not wait for an uncommitted removal, then stops listing the workspace once it commits', async () => {
      const workspaceId = await createSyntheticWorkspace(test.db);
      const owner = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.OWNER);
      const held = holdTransaction(test.db, async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, owner.memberId));
      });
      await held.ready;
      try {
        // The snapshot sees only committed state, so the read neither blocks behind the writer nor sees half of its change.
        await expect(listFor(owner)).resolves.toHaveLength(1);
      } finally {
        held.release();
        await held.finished;
      }
      await expect(listFor(owner)).resolves.toEqual([]);
    });
  });

  describe('GET / with the real reader behind the session', () => {
    /** Mounts the route the way the shared adapter does: the session check, then this handler over the real reader. */
    function mount(sessionUser: SessionUser | null, gap: () => Promise<unknown> = async () => {}) {
      const getSessionUser = jest.fn(async () => {
        const user = sessionUser;
        // A change commits after the session is verified and before the list runs.
        await gap();
        return user;
      });
      const app = new Hono<AuthContext>().use('*', requireAuth(getSessionUser)).get(
        '/',
        createWorkspaceListHandler((userId) => listWorkspacesForUser(test.db, userId))
      );
      return { app, getSessionUser };
    }

    const asSession = (member: Pick<SyntheticMember, 'userId'>): SessionUser => ({
      id: member.userId,
      name: 'Synthetic',
      role: 'user',
    });

    it('answers the caller’s workspaces privately and never another user’s', async () => {
      const mine = await createSyntheticWorkspace(test.db);
      const me = await addSyntheticMember(test.db, mine, WorkspaceRole.OWNER);
      const theirs = await createSyntheticWorkspace(test.db);
      await addSyntheticMember(test.db, theirs, WorkspaceRole.OWNER);

      const response = await mount(asSession(me)).app.request('/');
      const body = (await response.json()) as { workspaces: { id: string }[] };

      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(body.workspaces.map(({ id }) => id)).toEqual([mine]);
    });

    it('answers 401 without a session and reads nothing', async () => {
      const spy = jest.spyOn(test.db, 'transaction');
      try {
        const response = await mount(null).app.request('/');

        expect(response.status).toBe(401);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it('answers a private 401, with no list, when the account is gone by the time the list runs', async () => {
      const userId = await addLoneUser();
      const { app } = mount({ id: userId, name: 'Lone', role: 'user' }, async () => {
        await test.db.delete(users).where(eq(users.id, userId));
      });

      const response = await app.request('/');
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(body).toEqual({ error: { code: 'unauthorized', message: 'Sign in to continue.' } });
    });

    it('does not list a workspace whose member was removed after the session was verified', async () => {
      const kept = await createSyntheticWorkspace(test.db);
      const me = await addSyntheticMember(test.db, kept, WorkspaceRole.OWNER);
      const lost = await createSyntheticWorkspace(test.db);
      const lostMember = await joinWorkspace(me.userId, lost, WorkspaceRole.AGENT);
      const { app } = mount(asSession(me), async () => {
        await test.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, lostMember));
      });

      const response = await app.request('/');
      const body = (await response.json()) as { workspaces: { id: string }[] };

      expect(response.status).toBe(200);
      expect(body.workspaces.map(({ id }) => id)).toEqual([kept]);
    });

    it('fails closed with a generic 500 when a stored role is unknown, without leaking it', async () => {
      const workspaceId = await createSyntheticWorkspace(test.db);
      const me = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.OWNER);
      const reader = jest.fn(
        async () =>
          [
            {
              id: workspaceId,
              name: 'X',
              timezone: 'Asia/Kolkata',
              role: 'overlord',
              permissions: [],
            },
          ] as unknown as WorkspaceListItem[]
      );
      const app = new Hono<AuthContext>()
        .use(
          '*',
          requireAuth(async () => asSession(me))
        )
        // The handler validates its body against the public contract before it leaves.
        .get('/', createWorkspaceListHandler(reader));

      const response = await app.request('/');

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('overlord');
    });
  });
});
