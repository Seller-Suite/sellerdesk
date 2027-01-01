import {
  AuditAction,
  IDEMPOTENCY_KEY_HEADER,
  MEMBER_ADMIN_ERROR_CODES,
  UserRole,
  WorkspaceRole,
  changeMemberRoleResponseSchema,
  memberManagementResponseSchema,
  removeMemberResponseSchema,
} from '@repo/contracts';
import { auditEvents, users, workspaceMembers, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';

import type { SessionUser } from '../../src/middleware/types';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { changeMemberRole } from '../../src/modules/workspaceMembers/changeMemberRole';
import { readMemberRoster } from '../../src/modules/workspaceMembers/readMemberRoster';
import { removeMember } from '../../src/modules/workspaceMembers/removeMember';
import { createWorkspaceMemberRoutes } from '../../src/modules/workspaceMembers/routes';
import {
  addSyntheticMember,
  createSyntheticWorkspace,
  readStoredMember,
  readVersion,
  type SyntheticMember,
} from '../utils/memberFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const SESSION_HEADER = 'x-test-user-id';

describe('workspace member routes (real Postgres, synthetic data)', () => {
  let test: TestDatabase;
  let db: Database;
  let workspaceId: string;
  let owner: SyntheticMember;
  let admin: SyntheticMember;
  let agent: SyntheticMember;
  let keyCounter = 0;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    workspaceId = await createSyntheticWorkspace(db);
    owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
    admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
    agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
  });

  /** Builds the router over the real service; the signed-in user comes from a test header, membership from the real finder. */
  function buildApp(
    writesEnabled = true,
    membershipFor?: (
      workspaceId: string,
      userId: string
    ) => Promise<{ memberId: string; role: WorkspaceRole } | null>
  ) {
    const finder = createWorkspacesDependencies(db, async () => null);
    return createWorkspaceMemberRoutes({
      getSessionUser: async (headers): Promise<SessionUser | null> => {
        const userId = headers.get(SESSION_HEADER);
        if (!userId) {
          return null;
        }
        const [user] = await db.select().from(users).where(eq(users.id, userId));
        return user ? { id: user.id, name: user.name, role: user.role } : null;
      },
      findMembership: membershipFor ?? finder.findMembership,
      readMemberRoster: (request) => readMemberRoster(db, request),
      changeMemberRole: (request) => changeMemberRole(db, request),
      removeMember: (request) => removeMember(db, request),
      writesEnabled,
    });
  }

  const base = () => `/api/workspaces/${workspaceId}/members`;

  /** Sends a request as the given synthetic member (or nobody). */
  function send(
    app: ReturnType<typeof buildApp>,
    as: SyntheticMember | null,
    method: 'GET' | 'PATCH' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = { [IDEMPOTENCY_KEY_HEADER]: `key-${(keyCounter += 1)}` }
  ) {
    return app.request(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as ? { [SESSION_HEADER]: as.userId } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const rosterPath = () => `${base()}/management`;

  /** Reads the roster as a member and returns the entry for another member. */
  async function entryFor(
    app: ReturnType<typeof buildApp>,
    as: SyntheticMember,
    target: SyntheticMember
  ) {
    const response = await send(app, as, 'GET', rosterPath());
    const roster = memberManagementResponseSchema.parse(await response.json());
    return roster.members.find((member) => member.id === target.memberId)!;
  }

  describe('roster', () => {
    it('answers every active member, private and uncached, with the viewer-specific capabilities', async () => {
      const app = buildApp(false);
      const response = await send(app, agent, 'GET', rosterPath());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      const roster = memberManagementResponseSchema.parse(await response.json());
      expect(roster.currentMemberId).toBe(agent.memberId);
      expect(roster.members).toHaveLength(3);
      expect(JSON.stringify(roster)).not.toMatch(/@example\.test|userId|email/);
      expect(roster).toMatchObject({ workspaceId, writesEnabled: false });
      for (const member of roster.members) {
        expect(member.assignableRoles).toEqual([]);
        expect(member.canRemove).toBe(false);
      }
    });

    it('shows affordances only when the server reports writes enabled', async () => {
      const on = memberManagementResponseSchema.parse(
        await (await send(buildApp(true), owner, 'GET', rosterPath())).json()
      );
      expect(on.writesEnabled).toBe(true);
      expect(on.members.some((member) => member.assignableRoles.length > 0)).toBe(true);
    });

    it('exposes no names when the membership the request resolved does not belong to the signed-in user', async () => {
      // A stale or rebound membership: the finder answers another user’s member id for this session.
      const rebound = buildApp(true, async () => ({
        memberId: owner.memberId,
        role: WorkspaceRole.OWNER,
      }));
      const response = await send(rebound, agent, 'GET', rosterPath());
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      const text = await response.text();
      expect(text).not.toMatch(/Member [0-9a-f]{6}/);
      expect(await readStoredMember(db, owner.memberId)).toBeDefined();
    });

    it('does not release a real snapshot when the acting membership is removed before the route responds', async () => {
      const finder = createWorkspacesDependencies(db, async () => null);
      let inspections = 0;
      const app = buildApp(false, async (workspace, user) => {
        inspections++;
        if (inspections === 2) {
          await db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, agent.memberId));
        }
        return finder.findMembership(workspace, user);
      });
      const response = await send(app, agent, 'GET', rosterPath());
      expect(inspections).toBe(2);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      expect(await response.json()).not.toHaveProperty('members');
    });

    it('answers nothing after the member is removed, even with an earlier roster in hand', async () => {
      const app = buildApp();
      expect((await send(app, agent, 'GET', rosterPath())).status).toBe(200);
      const version = (await entryFor(app, owner, agent)).version;
      await send(app, owner, 'POST', `${base()}/${agent.memberId}/remove`, {
        expectedVersion: version,
      });
      const after = await send(app, agent, 'GET', rosterPath());
      expect(after.status).toBe(404);
      expect(JSON.stringify(await after.json())).not.toMatch(/displayName/);
    });

    it('answers 401 without a session and 404 for a non-member or an unknown workspace', async () => {
      const app = buildApp();
      expect((await send(app, null, 'GET', rosterPath())).status).toBe(401);

      const otherWorkspaceId = await createSyntheticWorkspace(db);
      const outsider = await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.OWNER);
      const denied = await send(app, outsider, 'GET', rosterPath());
      expect(denied.status).toBe(404);
      expect(await denied.json()).toMatchObject({ error: { code: 'workspace_not_found' } });

      const unknown = await send(
        app,
        owner,
        'GET',
        `/api/workspaces/00000000-0000-4000-8000-000000000000/members/management`
      );
      expect(unknown.status).toBe(404);
    });

    it('treats a platform admin who is not a member exactly like any other outsider', async () => {
      const app = buildApp();
      const [platformAdmin] = await db
        .insert(users)
        .values({
          email: 'platform@example.test',
          name: 'Platform',
          username: 'platform_admin',
          role: UserRole.ADMIN,
        })
        .returning({ id: users.id });
      const response = await app.request(rosterPath(), {
        headers: { [SESSION_HEADER]: platformAdmin!.id },
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'workspace_not_found' } });
    });
  });

  describe('role change', () => {
    it('changes a role, answers the new version, and replays an identical retry', async () => {
      const app = buildApp();
      const { version } = await entryFor(app, admin, agent);
      const headers = { [IDEMPOTENCY_KEY_HEADER]: 'route-retry' };
      const body = { role: WorkspaceRole.MODERATOR, expectedVersion: version };

      const first = await send(app, admin, 'PATCH', `${base()}/${agent.memberId}`, body, headers);
      expect(first.status).toBe(200);
      const created = changeMemberRoleResponseSchema.parse(await first.json());
      expect(created).toMatchObject({ previousRole: WorkspaceRole.AGENT, replayed: false });

      const retry = await send(app, admin, 'PATCH', `${base()}/${agent.memberId}`, body, headers);
      expect(retry.status).toBe(200);
      expect(changeMemberRoleResponseSchema.parse(await retry.json())).toEqual({
        ...created,
        replayed: true,
      });
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.MODERATOR);
    });

    it('answers 403 to a caller whose role does not hold the permission, before any write', async () => {
      const app = buildApp();
      const version = await readVersion(db, workspaceId, owner, admin.memberId);
      const response = await send(app, agent, 'PATCH', `${base()}/${admin.memberId}`, {
        role: WorkspaceRole.AGENT,
        expectedVersion: version,
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } });
      expect((await readStoredMember(db, admin.memberId))?.role).toBe(WorkspaceRole.ADMIN);
    });

    it('answers 403 when an admin targets an owner or another admin, and never lets an admin grant above their level', async () => {
      const app = buildApp();
      const ownerVersion = await readVersion(db, workspaceId, owner, owner.memberId);
      const agentVersion = await readVersion(db, workspaceId, owner, agent.memberId);

      const onOwner = await send(app, admin, 'PATCH', `${base()}/${owner.memberId}`, {
        role: WorkspaceRole.AGENT,
        expectedVersion: ownerVersion,
      });
      const promote = await send(app, admin, 'PATCH', `${base()}/${agent.memberId}`, {
        role: WorkspaceRole.ADMIN,
        expectedVersion: agentVersion,
      });
      expect([onOwner.status, promote.status]).toEqual([403, 403]);
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });

    it('answers 409 member_version_conflict for a stale version', async () => {
      const app = buildApp();
      const stale = (await entryFor(app, owner, agent)).version;
      await send(app, owner, 'PATCH', `${base()}/${agent.memberId}`, {
        role: WorkspaceRole.MODERATOR,
        expectedVersion: stale,
      });
      const response = await send(app, owner, 'PATCH', `${base()}/${agent.memberId}`, {
        role: WorkspaceRole.ADMIN,
        expectedVersion: stale,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT },
      });
    });

    it('answers 409 last_owner_protected for the only owner', async () => {
      const app = buildApp();
      const version = (await entryFor(app, owner, owner)).version;
      const response = await send(app, owner, 'PATCH', `${base()}/${owner.memberId}`, {
        role: WorkspaceRole.ADMIN,
        expectedVersion: version,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED },
      });
    });

    it('answers 409 idempotency_conflict when a key is reused for a different request', async () => {
      const app = buildApp();
      const version = (await entryFor(app, owner, agent)).version;
      const headers = { [IDEMPOTENCY_KEY_HEADER]: 'dup' };
      await send(
        app,
        owner,
        'PATCH',
        `${base()}/${agent.memberId}`,
        { role: WorkspaceRole.MODERATOR, expectedVersion: version },
        headers
      );
      const response = await send(
        app,
        owner,
        'PATCH',
        `${base()}/${agent.memberId}`,
        { role: WorkspaceRole.ADMIN, expectedVersion: version },
        headers
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'idempotency_conflict' } });
    });

    it('answers 422 for a same-role change, an unknown role, an extra field or a bad version', async () => {
      const app = buildApp();
      const version = (await entryFor(app, owner, agent)).version;
      const target = `${base()}/${agent.memberId}`;
      const sameRole = await send(app, owner, 'PATCH', target, {
        role: WorkspaceRole.AGENT,
        expectedVersion: version,
      });
      expect(sameRole.status).toBe(422);
      expect(await sameRole.json()).toMatchObject({
        error: { fields: { role: expect.any(String) } },
      });
      for (const bad of [
        { role: 'superuser', expectedVersion: version },
        { role: WorkspaceRole.MODERATOR, expectedVersion: version, userId: 'x' },
        { role: WorkspaceRole.MODERATOR, expectedVersion: 'abc' },
        { role: WorkspaceRole.MODERATOR },
      ]) {
        expect((await send(app, owner, 'PATCH', target, bad)).status).toBe(422);
      }
    });

    it('answers 422 without a usable idempotency key and 404 for a malformed or unknown member', async () => {
      const app = buildApp();
      const body = { role: WorkspaceRole.MODERATOR, expectedVersion: '1' };
      expect(
        (await send(app, owner, 'PATCH', `${base()}/${agent.memberId}`, body, {})).status
      ).toBe(422);
      expect(
        (
          await send(app, owner, 'PATCH', `${base()}/${agent.memberId}`, body, {
            [IDEMPOTENCY_KEY_HEADER]: 'bad key',
          })
        ).status
      ).toBe(422);
      expect((await send(app, owner, 'PATCH', `${base()}/not-a-uuid`, body)).status).toBe(404);
      expect(
        (await send(app, owner, 'PATCH', `${base()}/00000000-0000-4000-8000-000000000000`, body))
          .status
      ).toBe(404);
    });

    it('answers 404 for a member of another workspace and leaves them untouched', async () => {
      const app = buildApp();
      const otherWorkspaceId = await createSyntheticWorkspace(db);
      const stranger = await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.AGENT);
      const response = await send(app, owner, 'PATCH', `${base()}/${stranger.memberId}`, {
        role: WorkspaceRole.MODERATOR,
        expectedVersion: '1',
      });
      expect(response.status).toBe(404);
      expect((await readStoredMember(db, stranger.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });
  });

  describe('removal and leaving', () => {
    it('removes a member, and that member loses every permission on their very next request', async () => {
      const app = buildApp();
      expect((await send(app, agent, 'GET', rosterPath())).status).toBe(200);
      const version = (await entryFor(app, admin, agent)).version;

      const response = await send(app, admin, 'POST', `${base()}/${agent.memberId}/remove`, {
        expectedVersion: version,
      });
      expect(response.status).toBe(200);
      expect(removeMemberResponseSchema.parse(await response.json())).toMatchObject({
        memberId: agent.memberId,
        outcome: 'removed',
        replayed: false,
      });

      const next = await send(app, agent, 'GET', rosterPath());
      expect(next.status).toBe(404);
      expect(await next.json()).toMatchObject({ error: { code: 'workspace_not_found' } });
      const [audit] = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, AuditAction.MEMBER_REMOVED));
      expect(audit).toMatchObject({ actorMemberId: admin.memberId, targetId: agent.memberId });
    });

    it('lets a member leave and refuses the last owner', async () => {
      const app = buildApp();
      const agentVersion = (await entryFor(app, agent, agent)).version;
      const left = await send(app, agent, 'POST', `${base()}/${agent.memberId}/remove`, {
        expectedVersion: agentVersion,
      });
      expect(removeMemberResponseSchema.parse(await left.json()).outcome).toBe('left');

      const adminVersion = (await entryFor(app, owner, admin)).version;
      await send(app, owner, 'POST', `${base()}/${admin.memberId}/remove`, {
        expectedVersion: adminVersion,
      });
      const ownerVersion = (await entryFor(app, owner, owner)).version;
      const refused = await send(app, owner, 'POST', `${base()}/${owner.memberId}/remove`, {
        expectedVersion: ownerVersion,
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: { code: MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED },
      });
    });

    it('answers 403 when an agent tries to remove someone else', async () => {
      const app = buildApp();
      const version = (await entryFor(app, owner, admin)).version;
      const response = await send(app, agent, 'POST', `${base()}/${admin.memberId}/remove`, {
        expectedVersion: version,
      });
      expect(response.status).toBe(403);
      expect((await readStoredMember(db, admin.memberId))?.removedAt).toBeNull();
    });
  });

  describe('rollout gate', () => {
    it('answers 503 to every write before the body or the database, and still serves the roster', async () => {
      const app = buildApp(false);
      const patch = await send(app, owner, 'PATCH', `${base()}/${agent.memberId}`, '{not json');
      const remove = await send(app, owner, 'POST', `${base()}/${agent.memberId}/remove`, {
        expectedVersion: '1',
      });
      expect([patch.status, remove.status]).toEqual([503, 503]);
      expect(await patch.json()).toMatchObject({ error: { code: 'service_unavailable' } });
      expect((await send(app, owner, 'GET', rosterPath())).status).toBe(200);
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });
  });
});
