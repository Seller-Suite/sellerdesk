import { AuditAction, PERMISSIONS, WorkspaceRole } from '@repo/contracts';

import { changeMemberRole } from '../../../src/modules/workspaceMembers/changeMemberRole';
import { readMemberRoster } from '../../../src/modules/workspaceMembers/readMemberRoster';
import { removeMember } from '../../../src/modules/workspaceMembers/removeMember';
import { hashMemberRequest, toKnownRole } from '../../../src/modules/workspaceMembers/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const ACTOR_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ACTOR_USER_ID = 'a1111111-1111-4111-8111-111111111111';
const TARGET_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const JOINED = new Date('2026-12-01T10:00:00.000Z');

/** One member row as the locking query returns it. */
function memberRow(
  id: string,
  role: WorkspaceRole,
  overrides: Partial<{ userId: string | null; removedAt: Date | null; version: string }> = {}
) {
  return {
    id,
    userId: id === ACTOR_ID ? ACTOR_USER_ID : `user-of-${id}`,
    displayName: id === ACTOR_ID ? 'Actor' : 'Target',
    role,
    joinedAt: JOINED,
    removedAt: null,
    version: '100',
    ...overrides,
  };
}

const actor = (role: WorkspaceRole) => memberRow(ACTOR_ID, role);
const target = (role: WorkspaceRole, overrides = {}) => memberRow(TARGET_ID, role, overrides);

const BASE = {
  workspaceId: WORKSPACE_ID,
  actorMemberId: ACTOR_ID,
  actorUserId: ACTOR_USER_ID,
  idempotencyKey: 'key-1',
  targetMemberId: TARGET_ID,
};

/**
 * Queues the statements a request runs, in order: the key lock, the workspace lock, the member locks,
 * the earlier-request lookup and the owner count, then whatever the caller adds (update, audit insert).
 */
function scope(
  members: unknown[],
  extra: unknown[] = [],
  options: { workspace?: unknown[]; prior?: unknown[]; owners?: number } = {}
) {
  return createFakeDatabase([
    [],
    options.workspace ?? [{ id: WORKSPACE_ID }],
    members,
    options.prior ?? [],
    [{ count: options.owners ?? 2 }],
    ...extra,
  ]);
}

const roleRequest = (role: WorkspaceRole, expectedVersion = '100') => ({
  ...BASE,
  input: { role, expectedVersion },
});
const removeRequest = (expectedVersion = '100') => ({ ...BASE, input: { expectedVersion } });

/** The audit metadata a first request would have stored, so a retry finds it. */
function priorOf(action: AuditAction, requestHash: string, extra: Record<string, string> = {}) {
  return [
    {
      action,
      metadata: { idempotencyKey: 'key-1', requestHash, fromRole: WorkspaceRole.AGENT, ...extra },
    },
  ];
}

const changeHash = (role: WorkspaceRole, expectedVersion = '100') =>
  hashMemberRequest('change_role', WORKSPACE_ID, ACTOR_ID, TARGET_ID, [role, expectedVersion]);
const removeHash = (expectedVersion = '100') =>
  hashMemberRequest('remove', WORKSPACE_ID, ACTOR_ID, TARGET_ID, [expectedVersion]);

describe('changeMemberRole (fake database)', () => {
  it('updates the role under the version, writes the audit row and returns the new version', async () => {
    const { db, calls } = scope(
      [actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)],
      [[{ version: '200' }], []]
    );

    expect(await changeMemberRole(db, roleRequest(WorkspaceRole.MODERATOR))).toEqual({
      member: { id: TARGET_ID, role: WorkspaceRole.MODERATOR, version: '200' },
      previousRole: WorkspaceRole.AGENT,
      replayed: false,
    });
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ role: WorkspaceRole.MODERATOR });
    expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      actorMemberId: ACTOR_ID,
      action: AuditAction.MEMBER_ROLE_CHANGED,
      targetId: TARGET_ID,
      metadata: expect.objectContaining({
        fromRole: WorkspaceRole.AGENT,
        toRole: WorkspaceRole.MODERATOR,
      }),
    });
  });

  it('answers a retry from the recorded outcome without writing', async () => {
    const { db, calls } = scope([actor(WorkspaceRole.OWNER)], [], {
      prior: priorOf(AuditAction.MEMBER_ROLE_CHANGED, changeHash(WorkspaceRole.MODERATOR), {
        toRole: WorkspaceRole.MODERATOR,
        resultVersion: '200',
      }),
    });
    expect(await changeMemberRole(db, roleRequest(WorkspaceRole.MODERATOR))).toEqual({
      member: { id: TARGET_ID, role: WorkspaceRole.MODERATOR, version: '200' },
      previousRole: WorkspaceRole.AGENT,
      replayed: true,
    });
    expect(argsOf(calls, 'update')).toEqual([]);
    expect(argsOf(calls, 'insert')).toEqual([]);
  });

  it.each([
    [
      'a different request',
      priorOf(AuditAction.MEMBER_ROLE_CHANGED, 'other-hash', {
        toRole: WorkspaceRole.MODERATOR,
        resultVersion: '2',
      }),
    ],
    [
      'a different action',
      priorOf(AuditAction.MEMBER_REMOVED, changeHash(WorkspaceRole.MODERATOR)),
    ],
    [
      'an unreadable record',
      [{ action: AuditAction.MEMBER_ROLE_CHANGED, metadata: { nope: true } }],
    ],
    [
      'a record without its outcome',
      priorOf(AuditAction.MEMBER_ROLE_CHANGED, changeHash(WorkspaceRole.MODERATOR)),
    ],
  ])('refuses a reused key when the earlier record is %s', async (_label, prior) => {
    const { db } = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)], [], { prior });
    await expect(changeMemberRole(db, roleRequest(WorkspaceRole.MODERATOR))).rejects.toMatchObject({
      kind: 'idempotency_conflict',
    });
  });

  it.each([
    [
      'the workspace is not active',
      { workspace: [] },
      [actor(WorkspaceRole.OWNER)],
      'workspace_unavailable',
    ],
    ['the actor is not in the workspace', {}, [target(WorkspaceRole.AGENT)], 'not_a_member'],
    [
      'the actor was removed',
      {},
      [{ ...actor(WorkspaceRole.OWNER), removedAt: JOINED }, target(WorkspaceRole.AGENT)],
      'not_a_member',
    ],
    [
      'the user behind the actor differs',
      {},
      [
        memberRow(ACTOR_ID, WorkspaceRole.OWNER, { userId: 'someone-else' }),
        target(WorkspaceRole.AGENT),
      ],
      'not_a_member',
    ],
    ['the target is missing', {}, [actor(WorkspaceRole.OWNER)], 'member_not_found'],
    [
      'the target was removed',
      {},
      [actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT, { removedAt: JOINED })],
      'member_not_found',
    ],
  ])('refuses when %s', async (_label, options, members, kind) => {
    const { db } = scope(members, [], options);
    await expect(changeMemberRole(db, roleRequest(WorkspaceRole.MODERATOR))).rejects.toMatchObject({
      kind,
    });
  });

  it('refuses a role the actor may not assign, a stale version and an unchanged role', async () => {
    const admin = scope([actor(WorkspaceRole.ADMIN), target(WorkspaceRole.AGENT)]);
    await expect(
      changeMemberRole(admin.db, roleRequest(WorkspaceRole.ADMIN))
    ).rejects.toMatchObject({ kind: 'forbidden' });

    const stale = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)]);
    await expect(
      changeMemberRole(stale.db, roleRequest(WorkspaceRole.MODERATOR, '99'))
    ).rejects.toMatchObject({ kind: 'version_conflict' });

    const same = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)]);
    await expect(changeMemberRole(same.db, roleRequest(WorkspaceRole.AGENT))).rejects.toMatchObject(
      { kind: 'role_unchanged' }
    );
  });

  it('refuses to demote the only owner', async () => {
    const { db } = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.OWNER)], [], {
      owners: 1,
    });
    await expect(changeMemberRole(db, roleRequest(WorkspaceRole.ADMIN))).rejects.toMatchObject({
      kind: 'last_owner_protected',
    });
  });

  it('reports a version conflict when the guarded update touches no row', async () => {
    const { db, calls } = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)], [[]]);
    await expect(changeMemberRole(db, roleRequest(WorkspaceRole.MODERATOR))).rejects.toMatchObject({
      kind: 'version_conflict',
    });
    expect(argsOf(calls, 'insert')).toEqual([]);
  });
});

describe('removeMember (fake database)', () => {
  it('soft-removes another member and records a removal', async () => {
    const { db, calls } = scope(
      [actor(WorkspaceRole.ADMIN), target(WorkspaceRole.AGENT)],
      [[{ id: TARGET_ID }], []]
    );
    expect(await removeMember(db, removeRequest())).toEqual({
      memberId: TARGET_ID,
      outcome: 'removed',
      replayed: false,
    });
    expect(argsOf(calls, 'set')[0]?.[0]).toHaveProperty('removedAt');
    expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({ action: AuditAction.MEMBER_REMOVED });
  });

  it('records a leave when the actor removes themselves', async () => {
    const { db, calls } = scope([actor(WorkspaceRole.AGENT)], [[{ id: ACTOR_ID }], []]);
    expect(
      await removeMember(db, {
        ...BASE,
        targetMemberId: ACTOR_ID,
        input: { expectedVersion: '100' },
      })
    ).toEqual({ memberId: ACTOR_ID, outcome: 'left', replayed: false });
    expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({ action: AuditAction.MEMBER_LEFT });
  });

  it.each([
    [AuditAction.MEMBER_REMOVED, 'removed'],
    [AuditAction.MEMBER_LEFT, 'left'],
  ] as const)('answers a retry of %s from the record', async (action, outcome) => {
    const { db, calls } = scope([actor(WorkspaceRole.ADMIN)], [], {
      prior: priorOf(action, removeHash()),
    });
    expect(await removeMember(db, removeRequest())).toEqual({
      memberId: TARGET_ID,
      outcome,
      replayed: true,
    });
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('refuses a reused key for another request or action', async () => {
    const otherRequest = scope([actor(WorkspaceRole.ADMIN), target(WorkspaceRole.AGENT)], [], {
      prior: priorOf(AuditAction.MEMBER_REMOVED, 'other-hash'),
    });
    await expect(removeMember(otherRequest.db, removeRequest())).rejects.toMatchObject({
      kind: 'idempotency_conflict',
    });

    const otherAction = scope([actor(WorkspaceRole.ADMIN), target(WorkspaceRole.AGENT)], [], {
      prior: priorOf(AuditAction.MEMBER_ROLE_CHANGED, removeHash()),
    });
    await expect(removeMember(otherAction.db, removeRequest())).rejects.toMatchObject({
      kind: 'idempotency_conflict',
    });
  });

  it('refuses without authority, on a stale version and for the only owner', async () => {
    const adminOnOwner = scope([actor(WorkspaceRole.ADMIN), target(WorkspaceRole.OWNER)]);
    await expect(removeMember(adminOnOwner.db, removeRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });

    const stale = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)]);
    await expect(removeMember(stale.db, removeRequest('1'))).rejects.toMatchObject({
      kind: 'version_conflict',
    });

    const lastOwner = scope([actor(WorkspaceRole.OWNER)], [], { owners: 1 });
    await expect(
      removeMember(lastOwner.db, {
        ...BASE,
        targetMemberId: ACTOR_ID,
        input: { expectedVersion: '100' },
      })
    ).rejects.toMatchObject({ kind: 'last_owner_protected' });
  });

  it('reports a version conflict when the guarded update touches no row', async () => {
    const { db, calls } = scope([actor(WorkspaceRole.OWNER), target(WorkspaceRole.AGENT)], [[]]);
    await expect(removeMember(db, removeRequest())).rejects.toMatchObject({
      kind: 'version_conflict',
    });
    expect(argsOf(calls, 'insert')).toEqual([]);
  });
});

describe('readMemberRoster (fake database)', () => {
  const rosterRow = (id: string, role: WorkspaceRole) => ({
    id,
    displayName: id === ACTOR_ID ? 'Actor' : 'Target',
    role,
    joinedAt: JOINED,
    version: '100',
  });

  const rosterRequest = (overrides: Partial<Parameters<typeof readMemberRoster>[1]> = {}) => ({
    workspaceId: WORKSPACE_ID,
    actorMemberId: ACTOR_ID,
    actorUserId: ACTOR_USER_ID,
    permissions: PERMISSIONS,
    writesEnabled: true,
    ...overrides,
  });

  it('maps members with the viewer’s capabilities, protects the last owner and reads on one snapshot', async () => {
    const { db } = createFakeDatabase([
      [{ role: WorkspaceRole.OWNER }],
      [rosterRow(ACTOR_ID, WorkspaceRole.OWNER), rosterRow(TARGET_ID, WorkspaceRole.AGENT)],
    ]);
    const transaction = jest.spyOn(db, 'transaction');
    const roster = await readMemberRoster(db, rosterRequest());

    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(roster).toMatchObject({
      workspaceId: WORKSPACE_ID,
      currentMemberId: ACTOR_ID,
      writesEnabled: true,
    });
    expect(roster.members[0]).toMatchObject({
      isCurrent: true,
      joinedAt: JOINED.toISOString(),
      assignableRoles: [],
      canRemove: false,
    });
    expect(roster.members[1]).toMatchObject({
      isCurrent: false,
      canRemove: true,
      assignableRoles: expect.arrayContaining([
        WorkspaceRole.OWNER,
        WorkspaceRole.ADMIN,
        WorkspaceRole.MODERATOR,
      ]),
    });
  });

  it('offers nothing and says so while writes are off', async () => {
    const { db } = createFakeDatabase([
      [{ role: WorkspaceRole.OWNER }],
      [rosterRow(ACTOR_ID, WorkspaceRole.OWNER), rosterRow(TARGET_ID, WorkspaceRole.AGENT)],
    ]);
    const roster = await readMemberRoster(db, rosterRequest({ writesEnabled: false }));
    expect(roster.writesEnabled).toBe(false);
    for (const member of roster.members) {
      expect(member.assignableRoles).toEqual([]);
      expect(member.canRemove).toBe(false);
    }
  });

  it('reads nothing when the actor row does not match user, member and workspace', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    await expect(readMemberRoster(db, rosterRequest())).rejects.toMatchObject({
      kind: 'not_a_member',
    });
    expect(argsOf(calls, 'limit')).toEqual([]);
  });

  it('refuses when the actor vanishes from the snapshot’s list', async () => {
    const { db } = createFakeDatabase([
      [{ role: WorkspaceRole.AGENT }],
      [rosterRow(TARGET_ID, WorkspaceRole.AGENT)],
    ]);
    await expect(readMemberRoster(db, rosterRequest())).rejects.toMatchObject({
      kind: 'not_a_member',
    });
  });

  it.each([
    ['a malformed workspace id', { workspaceId: 'nope' }],
    ['a malformed member id', { actorMemberId: 'nope' }],
    ['a malformed user id', { actorUserId: 'nope' }],
    ['no members.view claim', { permissions: [] }],
  ])('refuses before any query for %s', async (_label, overrides) => {
    const { db, calls } = createFakeDatabase([]);
    await expect(readMemberRoster(db, rosterRequest(overrides))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(calls).toEqual([]);
  });
});

describe('member administration helpers', () => {
  it('hashes the same request identically regardless of id case, and different requests differently', () => {
    const upper = hashMemberRequest('remove', WORKSPACE_ID.toUpperCase(), ACTOR_ID, TARGET_ID, [
      '1',
    ]);
    expect(upper).toBe(hashMemberRequest('remove', WORKSPACE_ID, ACTOR_ID, TARGET_ID, ['1']));
    expect(upper).not.toBe(hashMemberRequest('remove', WORKSPACE_ID, ACTOR_ID, TARGET_ID, ['2']));
    expect(upper).not.toBe(
      hashMemberRequest('change_role', WORKSPACE_ID, ACTOR_ID, TARGET_ID, ['1'])
    );
  });

  it('fails loudly on a stored role it does not know', () => {
    expect(toKnownRole('owner')).toBe(WorkspaceRole.OWNER);
    expect(() => toKnownRole('superuser')).toThrow('unknown role');
  });
});
