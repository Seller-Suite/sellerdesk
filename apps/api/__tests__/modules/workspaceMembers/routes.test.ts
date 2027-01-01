import { MEMBER_ADMIN_ERROR_CODES, WorkspaceRole, permissionsForRole } from '@repo/contracts';
import { Hono } from 'hono';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../../src/middleware/types';

import {
  MemberAdminError,
  type MemberAdminErrorKind,
} from '../../../src/modules/workspaceMembers/errors';
import { createWorkspaceMemberRoutes } from '../../../src/modules/workspaceMembers/routes';
import type {
  MemberRemover,
  MemberRoleChanger,
  MemberRosterReader,
} from '../../../src/modules/workspaceMembers/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const TARGET_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const ROSTER_PATH = `/api/workspaces/${WORKSPACE_ID}/members/management`;
const MEMBER_PATH = `/api/workspaces/${WORKSPACE_ID}/members/${TARGET_ID}`;
const REMOVE_PATH = `${MEMBER_PATH}/remove`;
const ROLE_BODY = { role: WorkspaceRole.MODERATOR, expectedVersion: '123' };
const REMOVE_BODY = { expectedVersion: '123' };
const ROLE_RESULT = {
  member: { id: TARGET_ID, role: WorkspaceRole.MODERATOR, version: '456' },
  previousRole: WorkspaceRole.AGENT,
  replayed: false,
};
const REMOVE_RESULT = { memberId: TARGET_ID, outcome: 'removed' as const, replayed: false };
const ROSTER_RESULT = {
  workspaceId: WORKSPACE_ID,
  currentMemberId: MEMBER_ID,
  writesEnabled: true,
  members: [],
};

/** Builds the routes over stubbed services and a signed-in member of the test workspace. */
function buildApp(
  options: {
    signedIn?: boolean;
    member?: boolean;
    role?: WorkspaceRole;
    writesEnabled?: boolean;
    changeMemberRole?: MemberRoleChanger;
    removeMember?: MemberRemover;
    readMemberRoster?: MemberRosterReader;
    getSessionUser?: SessionUserReader;
    findMembership?: WorkspaceMembershipFinder;
  } = {}
) {
  const {
    signedIn = true,
    member = true,
    role = WorkspaceRole.ADMIN,
    writesEnabled = true,
  } = options;
  const services = {
    readMemberRoster: options.readMemberRoster ?? jest.fn(async () => ROSTER_RESULT),
    changeMemberRole: options.changeMemberRole ?? jest.fn(async () => ROLE_RESULT),
    removeMember: options.removeMember ?? jest.fn(async () => REMOVE_RESULT),
  };
  const app = new Hono().route(
    '/',
    createWorkspaceMemberRoutes({
      getSessionUser: options.getSessionUser ?? (async () => (signedIn ? TEST_USER : null)),
      findMembership:
        options.findMembership ??
        (async (workspaceId) =>
          member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null),
      writesEnabled,
      ...services,
    })
  );
  return { app, services };
}

/** Sends a write with a JSON body and, by default, a valid idempotency key. */
function write(
  app: Hono,
  method: 'PATCH' | 'POST',
  path: string,
  body: unknown,
  headers: Record<string, string> = { 'Idempotency-Key': 'key-1' }
) {
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('workspace member routes (stubbed services)', () => {
  describe('roster', () => {
    it('answers the roster for the session member, private and uncached', async () => {
      const { app, services } = buildApp({ role: WorkspaceRole.AGENT });
      const response = await app.request(ROSTER_PATH);

      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      expect(await response.json()).toEqual(ROSTER_RESULT);
      // The actor is bound by the authenticated user as well as the member, with the live permissions.
      expect(services.readMemberRoster).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        actorMemberId: MEMBER_ID,
        actorUserId: TEST_USER.id,
        permissions: permissionsForRole(WorkspaceRole.AGENT),
        writesEnabled: true,
      });
    });

    it.each([TARGET_ID, 'invalid-member'])(
      'refuses a retired or malformed expected actor before reading (%s)',
      async (expectedMemberId) => {
        const { app, services } = buildApp();
        const refused = await app.request(ROSTER_PATH, {
          headers: { 'X-Expected-Member-Id': expectedMemberId },
        });
        expect(refused.status).toBe(404);
        expect(refused.headers.get('Cache-Control')).toMatch(/no-store/);
        expect(services.readMemberRoster).not.toHaveBeenCalled();
        const current = await app.request(ROSTER_PATH, {
          headers: { 'X-Expected-Member-Id': MEMBER_ID },
        });
        expect(current.status).toBe(200);
        expect(services.readMemberRoster).toHaveBeenCalledTimes(1);
      }
    );

    it('discards the roster if its original session is revoked during the snapshot', async () => {
      const getSessionUser = jest
        .fn<ReturnType<SessionUserReader>, Parameters<SessionUserReader>>()
        .mockResolvedValueOnce(TEST_USER)
        .mockResolvedValueOnce(null);
      const { app, services } = buildApp({ getSessionUser });
      const response = await app.request(ROSTER_PATH, {
        headers: { 'x-test-session': 'synthetic-original' },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      expect(await response.json()).not.toHaveProperty('members');
      expect(services.readMemberRoster).toHaveBeenCalledTimes(1);
      expect(getSessionUser).toHaveBeenCalledTimes(2);
      expect(getSessionUser.mock.calls[1]?.[0].get('x-test-session')).toBe('synthetic-original');
    });

    it.each([
      [null, 404],
      [{ memberId: TARGET_ID, role: WorkspaceRole.ADMIN }, 404],
      [{ memberId: MEMBER_ID, role: WorkspaceRole.AGENT }, 403],
    ] as const)(
      'discards the snapshot after membership/role changes (%s)',
      async (fresh, status) => {
        const findMembership = jest
          .fn<ReturnType<WorkspaceMembershipFinder>, Parameters<WorkspaceMembershipFinder>>()
          .mockResolvedValueOnce({ memberId: MEMBER_ID, role: WorkspaceRole.ADMIN })
          .mockResolvedValueOnce(fresh);
        const response = await buildApp({ findMembership }).app.request(ROSTER_PATH);
        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
        expect(await response.json()).not.toHaveProperty('members');
      }
    );

    it('answers 401 without a session and 404 for a non-member or malformed workspace', async () => {
      expect((await buildApp({ signedIn: false }).app.request(ROSTER_PATH)).status).toBe(401);
      expect((await buildApp({ member: false }).app.request(ROSTER_PATH)).status).toBe(404);
      expect((await buildApp().app.request('/api/workspaces/nope/members/management')).status).toBe(
        404
      );
    });

    it('answers a refused roster privately: 403 for a missing permission, 404 for a lost membership', async () => {
      for (const [kind, status] of [
        ['forbidden', 403],
        ['not_a_member', 404],
      ] as const) {
        const { app } = buildApp({
          readMemberRoster: async () => {
            throw new MemberAdminError(kind);
          },
        });
        const response = await app.request(ROSTER_PATH);
        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
      }
    });

    it('maps a roster refusal to its answer and lets other failures propagate', async () => {
      const refused = buildApp({
        readMemberRoster: async () => {
          throw new MemberAdminError('not_a_member');
        },
      });
      expect((await refused.app.request(ROSTER_PATH)).status).toBe(404);

      const broken = buildApp({
        readMemberRoster: async () => {
          throw new Error('boom');
        },
      });
      expect((await broken.app.request(ROSTER_PATH)).status).toBe(500);
    });
  });

  it.each(['PATCH', 'POST'] as const)(
    'refuses %s when the expected actor is no longer resolved',
    async (method) => {
      const { app, services } = buildApp();
      const response = await write(
        app,
        method,
        method === 'PATCH' ? MEMBER_PATH : REMOVE_PATH,
        method === 'PATCH' ? ROLE_BODY : REMOVE_BODY,
        { 'Idempotency-Key': 'key-1', 'X-Expected-Member-Id': TARGET_ID }
      );
      expect(response.status).toBe(404);
      expect(services.changeMemberRole).not.toHaveBeenCalled();
      expect(services.removeMember).not.toHaveBeenCalled();
    }
  );

  it.each(['PATCH', 'POST'] as const)(
    'does not dispatch %s if the original session retires after validation',
    async (method) => {
      const getSessionUser = jest
        .fn<ReturnType<SessionUserReader>, Parameters<SessionUserReader>>()
        .mockResolvedValueOnce(TEST_USER)
        .mockResolvedValueOnce(null);
      const { app, services } = buildApp({ getSessionUser });
      const response = await write(
        app,
        method,
        method === 'PATCH' ? MEMBER_PATH : REMOVE_PATH,
        method === 'PATCH' ? ROLE_BODY : REMOVE_BODY
      );
      expect(response.status).toBe(401);
      expect(services.changeMemberRole).not.toHaveBeenCalled();
      expect(services.removeMember).not.toHaveBeenCalled();
    }
  );

  describe('role change', () => {
    it('calls the service with the session identity, the path member and the validated body', async () => {
      const { app, services } = buildApp();
      const response = await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(ROLE_RESULT);
      expect(services.changeMemberRole).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        actorMemberId: MEMBER_ID,
        actorUserId: TEST_USER.id,
        idempotencyKey: 'key-1',
        targetMemberId: TARGET_ID,
        input: ROLE_BODY,
      });
    });

    it('answers 403 for a role without the permission and never calls the service', async () => {
      const { app, services } = buildApp({ role: WorkspaceRole.MODERATOR });
      const response = await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY);
      expect(response.status).toBe(403);
      expect(services.changeMemberRole).not.toHaveBeenCalled();
    });

    it('answers 422 for a missing or malformed idempotency key', async () => {
      const { app, services } = buildApp();
      expect((await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY, {})).status).toBe(422);
      const bad = await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY, {
        'Idempotency-Key': 'has space',
      });
      expect(bad.status).toBe(422);
      expect(await bad.json()).toMatchObject({
        error: { fields: { 'Idempotency-Key': expect.any(String) } },
      });
      expect(services.changeMemberRole).not.toHaveBeenCalled();
    });

    it('answers 404 for a malformed member id', async () => {
      const { app } = buildApp();
      const response = await write(
        app,
        'PATCH',
        `/api/workspaces/${WORKSPACE_ID}/members/not-a-uuid`,
        ROLE_BODY
      );
      expect(response.status).toBe(404);
    });

    it('answers 422 naming the fields of an invalid body, and refuses extra fields', async () => {
      const { app, services } = buildApp();
      for (const body of [
        { role: 'god', expectedVersion: '1' },
        { role: WorkspaceRole.AGENT },
        { ...ROLE_BODY, memberId: 'x' },
        { ...ROLE_BODY, expectedVersion: '1.5' },
      ]) {
        const response = await write(app, 'PATCH', MEMBER_PATH, body);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: { code: 'validation_failed' } });
      }
      expect((await write(app, 'PATCH', MEMBER_PATH, '{broken')).status).toBeGreaterThanOrEqual(
        400
      );
      expect(services.changeMemberRole).not.toHaveBeenCalled();
    });
  });

  describe('removal', () => {
    it('calls the service for any active member, since leaving needs no management permission', async () => {
      const { app, services } = buildApp({ role: WorkspaceRole.AGENT });
      const response = await write(app, 'POST', REMOVE_PATH, REMOVE_BODY);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(REMOVE_RESULT);
      expect(services.removeMember).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        actorMemberId: MEMBER_ID,
        actorUserId: TEST_USER.id,
        idempotencyKey: 'key-1',
        targetMemberId: TARGET_ID,
        input: REMOVE_BODY,
      });
    });

    it('answers 422 without a key and for a bad body, and 404 for a malformed member id', async () => {
      const { app, services } = buildApp();
      expect((await write(app, 'POST', REMOVE_PATH, REMOVE_BODY, {})).status).toBe(422);
      expect((await write(app, 'POST', REMOVE_PATH, { expectedVersion: 'x' })).status).toBe(422);
      expect(
        (
          await write(
            app,
            'POST',
            `/api/workspaces/${WORKSPACE_ID}/members/nope/remove`,
            REMOVE_BODY
          )
        ).status
      ).toBe(404);
      expect(services.removeMember).not.toHaveBeenCalled();
    });
  });

  describe('refusals', () => {
    const CASES: readonly [MemberAdminErrorKind, number, string][] = [
      ['forbidden', 403, 'forbidden'],
      ['not_a_member', 404, 'workspace_not_found'],
      ['workspace_unavailable', 404, 'workspace_not_found'],
      ['member_not_found', 404, 'not_found'],
      ['version_conflict', 409, MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT],
      ['last_owner_protected', 409, MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED],
      ['idempotency_conflict', 409, 'idempotency_conflict'],
      ['role_unchanged', 422, 'validation_failed'],
    ];

    it.each(CASES)('maps %s to %i %s for both writes', async (kind, status, code) => {
      const refuse = async () => {
        throw new MemberAdminError(kind);
      };
      const { app } = buildApp({ changeMemberRole: refuse, removeMember: refuse });

      for (const response of [
        await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY),
        await write(app, 'POST', REMOVE_PATH, REMOVE_BODY),
      ]) {
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ error: { code } });
      }
    });

    it('does not turn an unexpected failure into a handled refusal', async () => {
      const { app } = buildApp({
        changeMemberRole: async () => {
          throw new Error('database down');
        },
      });
      expect((await write(app, 'PATCH', MEMBER_PATH, ROLE_BODY)).status).toBe(500);
    });
  });

  describe('rollout gate', () => {
    it('answers 503 to writes before reading the body or calling a service, and still serves the roster', async () => {
      const { app, services } = buildApp({ writesEnabled: false });
      const patch = await write(app, 'PATCH', MEMBER_PATH, '{broken');
      const remove = await write(app, 'POST', REMOVE_PATH, REMOVE_BODY);

      expect([patch.status, remove.status]).toEqual([503, 503]);
      expect(await patch.json()).toMatchObject({ error: { code: 'service_unavailable' } });
      expect(services.changeMemberRole).not.toHaveBeenCalled();
      expect(services.removeMember).not.toHaveBeenCalled();
      expect((await app.request(ROSTER_PATH)).status).toBe(200);
      expect(services.readMemberRoster).toHaveBeenCalledWith(
        expect.objectContaining({ writesEnabled: false })
      );
    });
  });
});
