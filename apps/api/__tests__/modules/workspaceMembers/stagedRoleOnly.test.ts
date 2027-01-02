import { AuditAction, WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';

import { changeMemberRole } from '../../../src/modules/workspaceMembers/changeMemberRole';
import type { MemberScope, Tx } from '../../../src/modules/workspaceMembers/memberScope';
import { readMemberRoster } from '../../../src/modules/workspaceMembers/readMemberRoster';
import { createStagedRoleOnlyRoutes } from '../../../src/modules/workspaceMembers/stagedRoleOnly';
import { createWorkspacesDependencies } from '../../../src/modules/workspaces/utils';

jest.mock('../../../src/modules/workspaceMembers/changeMemberRole');
jest.mock('../../../src/modules/workspaceMembers/readMemberRoster');
jest.mock('../../../src/modules/workspaces/utils');

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WORKSPACE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACTOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SESSION = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const base = '/api/workspaces/' + WORKSPACE + '/members';
const credential = {
  user: { id: USER, name: 'Synthetic', role: 'user', emailVerified: true },
  session: { id: SESSION, userId: USER, token: 'synthetic-test-token' },
};
const mockRoster = jest.mocked(readMemberRoster);
const mockChange = jest.mocked(changeMemberRole);
const mockDependencies = jest.mocked(createWorkspacesDependencies);
const member = (id: string, role: WorkspaceRole, isCurrent: boolean) => ({
  id,
  role,
  isCurrent,
  displayName: 'Synthetic',
  joinedAt: '2026-01-01T00:00:00.000Z',
  version: '1',
  assignableRoles: [WorkspaceRole.OWNER, WorkspaceRole.MODERATOR],
  canRemove: true,
});
const roster = () => ({
  workspaceId: WORKSPACE,
  currentMemberId: ACTOR,
  writesEnabled: true,
  members: [
    member(ACTOR, WorkspaceRole.OWNER, true),
    member(TARGET, WorkspaceRole.AGENT, false),
    member(OTHER, WorkspaceRole.OWNER, false),
  ],
});
const locked = (id: string, role: WorkspaceRole) => ({
  id,
  role,
  userId: USER,
  displayName: 'Synthetic',
  joinedAt: new Date(0),
  removedAt: null,
  version: '1',
});
const result = {
  member: { id: TARGET, role: WorkspaceRole.MODERATOR, version: '2' },
  previousRole: WorkspaceRole.AGENT,
  replayed: false,
};

function fixture(enabled = true, actorRole = WorkspaceRole.OWNER) {
  let actorRow: Record<string, unknown> | undefined = {
    token: credential.session.token,
    memberId: ACTOR,
    role: actorRole,
    workspaceId: WORKSPACE,
  };
  let sessionRow: Record<string, unknown> | undefined = { token: credential.session.token };
  let unexpired = true;
  let queryCount = 0;
  const rosterQuery = {
    from: () => rosterQuery,
    innerJoin: () => rosterQuery,
    leftJoin: () => rosterQuery,
    where: async () => (actorRow ? [actorRow] : []),
  };
  const db = { select: () => rosterQuery } as unknown as Database;
  const scope: MemberScope = {
    actor: locked(ACTOR, actorRole),
    target: locked(TARGET, WorkspaceRole.AGENT),
    activeOwnerCount: 2,
    priorRequest: null,
  };
  const txQuery = {
    from: () => txQuery,
    where: () => {
      const rows =
        ++queryCount % 2 === 1
          ? sessionRow
            ? [sessionRow]
            : []
          : unexpired
            ? [{ id: SESSION }]
            : [];
      return Object.assign(Promise.resolve(rows), { for: async () => rows });
    },
  };
  const tx = { select: () => txQuery } as unknown as Tx;
  mockDependencies.mockReturnValue({
    findMembership: async () => ({ memberId: ACTOR, role: actorRole }),
  } as unknown as ReturnType<typeof createWorkspacesDependencies>);
  mockRoster.mockImplementation(async (_db, request) => ({
    ...roster(),
    writesEnabled: request.writesEnabled,
  }));
  mockChange.mockImplementation(async (_db, _request, guard) => {
    await guard?.(tx, scope);
    return result;
  });
  const getSession = jest.fn(async () => credential);
  const app = createStagedRoleOnlyRoutes({ db, getSession, enabled });
  function request(
    method: 'GET' | 'PATCH' | 'POST',
    path: string,
    body?: unknown,
    actorClaim: string | null = ACTOR
  ) {
    return app.request(base + path, {
      method,
      headers: {
        ...(actorClaim === null ? {} : { 'X-Expected-Member-Id': actorClaim }),
        'Content-Type': 'application/json',
        'Idempotency-Key': 'synthetic-key',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  const change = (role = WorkspaceRole.MODERATOR, target = TARGET, claim: string | null = ACTOR) =>
    request('PATCH', '/' + target, { role, expectedVersion: '1' }, claim);
  return {
    request,
    change,
    scope,
    getSession,
    setActorRow: (row: Record<string, unknown> | undefined) => {
      actorRow = row;
    },
    setSession: (row: Record<string, unknown> | undefined) => {
      sessionRow = row;
    },
    setExpired: () => {
      unexpired = false;
    },
    actorRow: () => actorRow!,
  };
}

beforeEach(() => jest.resetAllMocks());

it('separates positive role-only roster and PATCH from removal; disabled stage remains read-only', async () => {
  const f = fixture();
  const response = await f.request('GET', '/management');
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.members[0].assignableRoles).toEqual([]);
  expect(body.members[1].assignableRoles).toEqual([WorkspaceRole.MODERATOR]);
  expect(body.members[2].assignableRoles).toEqual([]);
  expect(body.members.every((row: { canRemove: boolean }) => !row.canRemove)).toBe(true);
  expect((await f.change()).status).toBe(200);
  expect((await f.request('POST', '/' + TARGET + '/remove', { expectedVersion: '1' })).status).toBe(
    503
  );
  const off = fixture(false);
  expect((await off.change()).status).toBe(503);
  const readOff = await (await off.request('GET', '/management')).json();
  expect(readOff.writesEnabled).toBe(false);
  expect(
    readOff.members.every((row: { assignableRoles: unknown[] }) => !row.assignableRoles.length)
  ).toBe(true);
});

it('requires exact claim and signed session shape for both reads and writes', async () => {
  const f = fixture();
  expect((await f.request('GET', '/management', undefined, null)).status).toBe(404);
  expect((await f.change(WorkspaceRole.MODERATOR, TARGET, null)).status).toBe(404);
  expect((await f.change(WorkspaceRole.MODERATOR, TARGET, OTHER)).status).toBe(404);
  f.getSession
    .mockResolvedValueOnce(credential)
    .mockResolvedValueOnce({ ...credential, session: undefined } as never);
  expect((await f.request('GET', '/management')).status).toBe(401);
  f.getSession
    .mockResolvedValueOnce(credential)
    .mockResolvedValueOnce({ ...credential, user: { ...credential.user, id: OTHER } });
  expect((await f.change()).status).toBe(401);
  f.getSession
    .mockResolvedValueOnce(credential)
    .mockResolvedValueOnce({ ...credential, session: { ...credential.session, userId: OTHER } });
  expect((await f.request('GET', '/management')).status).toBe(401);
  expect(mockChange).not.toHaveBeenCalled();
});

it.each([
  [undefined, 401],
  [{ token: 'changed' }, 401],
  [{ memberId: OTHER }, 404],
  [{ workspaceId: OTHER }, 404],
  [{ role: WorkspaceRole.ADMIN }, 403],
] as const)('refuses a retired final roster snapshot %j', async (patch, status) => {
  const f = fixture();
  f.setActorRow(patch ? { ...f.actorRow(), ...patch } : undefined);
  const response = await f.request('GET', '/management');
  expect(response.status).toBe(status);
  expect(await response.json()).not.toHaveProperty('members');
});

it.each([{ workspaceId: OTHER }, { currentMemberId: OTHER }])(
  'rejects roster scope mismatch %j',
  async (patch) => {
    const f = fixture();
    mockRoster.mockResolvedValueOnce({ ...roster(), ...patch });
    expect((await f.request('GET', '/management')).status).toBe(404);
  }
);

it.each([
  ['absent', undefined],
  ['changed', { token: 'changed' }],
] as const)('refuses %s locked session without business effect', async (_label, value) => {
  const f = fixture();
  f.setSession(value);
  expect((await f.change()).status).toBe(401);
});
it('refuses expiry during the held session lock', async () => {
  const f = fixture();
  f.setExpired();
  expect((await f.change()).status).toBe(401);
});
it('never admits self or owner changes, including target changed under the lock', async () => {
  const f = fixture();
  expect((await f.change(WorkspaceRole.ADMIN, ACTOR)).status).toBe(403);
  expect((await f.change(WorkspaceRole.OWNER)).status).toBe(403);
  f.scope.target.role = WorkspaceRole.OWNER;
  expect((await f.change()).status).toBe(403);
  f.scope.target.role = WorkspaceRole.AGENT;
  f.scope.actor.role = WorkspaceRole.ADMIN;
  expect((await f.change()).status).toBe(403);
  f.scope.actor.role = WorkspaceRole.OWNER;
  f.scope.target.id = OTHER;
  expect((await f.change()).status).toBe(403);
  f.scope.target.id = TARGET;
  f.scope.target.removedAt = new Date();
  expect((await f.change()).status).toBe(403);
  const admin = fixture(true, WorkspaceRole.ADMIN);
  admin.scope.target.role = WorkspaceRole.ADMIN;
  expect((await admin.change()).status).toBe(403);
});
it('guards replay payload/current outcome and current permissions before exposing a result', async () => {
  const f = fixture();
  f.scope.target.role = WorkspaceRole.MODERATOR;
  f.scope.target.version = '2';
  f.scope.priorRequest = {
    action: AuditAction.MEMBER_ROLE_CHANGED,
    metadata: {
      idempotencyKey: 'synthetic-key',
      requestHash: 'a'.repeat(64),
      fromRole: WorkspaceRole.AGENT,
      toRole: WorkspaceRole.MODERATOR,
      resultVersion: '2',
    },
  };
  expect((await f.change()).status).toBe(200);
  f.scope.target.version = '3';
  expect((await f.change()).status).toBe(409);
  f.scope.target.version = '2';
  f.scope.priorRequest.metadata.toRole = WorkspaceRole.ADMIN;
  expect((await f.change()).status).toBe(409);
  f.scope.priorRequest.metadata.toRole = WorkspaceRole.MODERATOR;
  f.scope.priorRequest.metadata.fromRole = WorkspaceRole.OWNER;
  expect((await f.change()).status).toBe(403);
  f.scope.priorRequest.metadata.fromRole = 'invalid';
  expect((await f.change()).status).toBe(409);
  f.scope.priorRequest.metadata.fromRole = WorkspaceRole.AGENT;
  f.scope.priorRequest.metadata.toRole = undefined;
  expect((await f.change()).status).toBe(409);
});
