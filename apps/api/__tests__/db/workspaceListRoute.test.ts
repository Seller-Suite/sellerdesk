import { randomUUID } from 'node:crypto';

import { permissionsForRole, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { errorHandler } from '../../src/middleware/errorHandler';
import type { RequestContext, SessionUser } from '../../src/middleware/types';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  addSyntheticMember,
  createSyntheticWorkspace,
  type SyntheticMember,
} from '../utils/memberFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction } from '../utils/transactionHolders';

const BASE = '/api/workspaces';

describe('GET /api/workspaces through the mounted workspace routes (real Postgres)', () => {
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

  /** The real workspace routes over the real dependencies; the session reader answers as the given user, after an optional gap. */
  function mount(sessionUser: SessionUser, gap: () => Promise<unknown> = async () => undefined) {
    const getSessionUser = async () => {
      await gap();
      return sessionUser;
    };
    const dependencies = createWorkspacesDependencies(test.db, getSessionUser);
    return new Hono<RequestContext>()
      .route(BASE, createWorkspaceRoutes(dependencies))
      .onError(errorHandler);
  }

  const asUser = (member: Pick<SyntheticMember, 'userId'>): SessionUser => ({
    id: member.userId,
    name: 'Synthetic',
    role: 'user',
  });

  /** Adds an existing synthetic user to another workspace. */
  async function joinWorkspace(userId: string, workspaceId: string, role: WorkspaceRole) {
    const [member] = await test.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role, displayName: 'Synthetic member' })
      .returning({ id: workspaceMembers.id });
    return member!.id;
  }

  const listIds = async (app: ReturnType<typeof mount>) => {
    const response = await app.request(BASE);
    const body = (await response.json()) as { workspaces?: { id: string }[] };
    return { response, ids: body.workspaces?.map(({ id }) => id) };
  };

  it('lists the caller’s active workspaces, privately, with the caller’s own role and permissions', async () => {
    const shared = await createSyntheticWorkspace(test.db);
    const owner = await addSyntheticMember(test.db, shared, WorkspaceRole.OWNER);
    const agent = await addSyntheticMember(test.db, shared, WorkspaceRole.AGENT);
    const other = await createSyntheticWorkspace(test.db);
    await addSyntheticMember(test.db, other, WorkspaceRole.OWNER);

    const ownerView = await mount(asUser(owner)).request(BASE);
    const agentView = await mount(asUser(agent)).request(BASE);

    expect(ownerView.status).toBe(200);
    expect(ownerView.headers.get('Cache-Control')).toBe('private, no-store');
    const ownerBody = (await ownerView.json()) as { workspaces: { id: string; role: string }[] };
    const agentBody = (await agentView.json()) as {
      workspaces: { id: string; permissions: string[] }[];
    };
    expect(ownerBody.workspaces).toEqual([
      expect.objectContaining({ id: shared, role: WorkspaceRole.OWNER }),
    ]);
    expect(agentBody.workspaces).toEqual([
      expect.objectContaining({
        id: shared,
        permissions: permissionsForRole(WorkspaceRole.AGENT),
      }),
    ]);
  });

  it('retires a removed member on the very next list, and the same adapter refuses them that workspace', async () => {
    const workspaceId = await createSyntheticWorkspace(test.db);
    const member = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.ADMIN);
    const app = mount(asUser(member));
    expect((await listIds(app)).ids).toEqual([workspaceId]);
    expect((await app.request(`${BASE}/${workspaceId}/write-capabilities`)).status).toBe(200);

    await test.db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, member.memberId));

    expect((await listIds(app)).ids).toEqual([]);
    expect((await app.request(`${BASE}/${workspaceId}/write-capabilities`)).status).toBe(404);
  });

  it('shows a demotion at once, and stops listing a workspace that is being deleted', async () => {
    const stays = await createSyntheticWorkspace(test.db);
    const member = await addSyntheticMember(test.db, stays, WorkspaceRole.ADMIN);
    const leaving = await createSyntheticWorkspace(test.db);
    await joinWorkspace(member.userId, leaving, WorkspaceRole.OWNER);
    const app = mount(asUser(member));
    expect((await listIds(app)).ids).toHaveLength(2);

    await test.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, member.memberId));
    await test.db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, leaving));

    const response = await app.request(BASE);
    const body = (await response.json()) as { workspaces: { id: string; role: string }[] };
    expect(body.workspaces).toEqual([
      expect.objectContaining({ id: stays, role: WorkspaceRole.AGENT }),
    ]);
  });

  it('answers a private 401 with no list when the account is gone after the session was verified', async () => {
    const [user] = await test.db
      .insert(users)
      .values({ email: 'lone@example.test', name: 'Lone', username: 'lone_user' })
      .returning({ id: users.id });
    const app = mount({ id: user!.id, name: 'Lone', role: 'user' }, async () => {
      await test.db.delete(users).where(eq(users.id, user!.id));
    });

    const response = await app.request(BASE);

    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      error: { code: 'unauthorized', message: 'Sign in to continue.' },
    });
  });

  it('answers 401 for a session user id that is not an account id, without reading memberships', async () => {
    const app = mount({ id: randomUUID(), name: 'Ghost', role: 'user' });

    const response = await app.request(BASE);

    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('workspaces');
  });

  it('does not wait for an uncommitted removal, then reflects it once it commits', async () => {
    const workspaceId = await createSyntheticWorkspace(test.db);
    const member = await addSyntheticMember(test.db, workspaceId, WorkspaceRole.OWNER);
    const app = mount(asUser(member));
    const held = holdTransaction(test.db, async (tx) => {
      await tx
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, member.memberId));
    });
    await held.ready;
    try {
      expect((await listIds(app)).ids).toEqual([workspaceId]);
    } finally {
      held.release();
      await held.finished;
    }
    expect((await listIds(app)).ids).toEqual([]);
  });

  it('keeps two users’ lists apart when they read at the same moment', async () => {
    const first = await createSyntheticWorkspace(test.db);
    const second = await createSyntheticWorkspace(test.db);
    const one = await addSyntheticMember(test.db, first, WorkspaceRole.OWNER);
    const two = await addSyntheticMember(test.db, second, WorkspaceRole.OWNER);
    const appOne = mount(asUser(one));
    const appTwo = mount(asUser(two));

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) => listIds(index % 2 === 0 ? appOne : appTwo))
    );

    expect(results.map(({ ids }) => ids)).toEqual(
      Array.from({ length: 8 }, (_, index) => (index % 2 === 0 ? [first] : [second]))
    );
  });
});
