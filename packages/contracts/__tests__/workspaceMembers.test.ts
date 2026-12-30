import {
  MEMBER_ADMIN_ERROR_CODES,
  MEMBER_VERSION_PATTERN,
  WorkspaceRole,
  changeMemberRoleInputSchema,
  changeMemberRoleResponseSchema,
  managedMemberSchema,
  memberManagementResponseSchema,
  removeMemberInputSchema,
  removeMemberResponseSchema,
} from '../src';

const ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const MEMBER = {
  id: ID,
  displayName: 'Synthetic Member',
  role: WorkspaceRole.AGENT,
  joinedAt: '2026-12-01T10:00:00.000Z',
  version: '1764583200000000',
  isCurrent: false,
  assignableRoles: [WorkspaceRole.MODERATOR],
  canRemove: true,
};

describe('workspace member administration contract', () => {
  it('names the two member-specific error codes in snake_case', () => {
    expect(MEMBER_ADMIN_ERROR_CODES).toEqual({
      VERSION_CONFLICT: 'member_version_conflict',
      LAST_OWNER_PROTECTED: 'last_owner_protected',
    });
  });

  it('accepts only digit strings as a member version', () => {
    for (const valid of ['0', '1764583200000000']) {
      expect(MEMBER_VERSION_PATTERN.test(valid)).toBe(true);
    }
    for (const invalid of ['', 'abc', '1.5', '-1', ' 1', '1'.repeat(21)]) {
      expect(MEMBER_VERSION_PATTERN.test(invalid)).toBe(false);
    }
  });

  it('parses a roster of managed members and rejects an unknown role or a missing capability', () => {
    const roster = { workspaceId: ID, currentMemberId: ID, writesEnabled: true, members: [MEMBER] };
    expect(memberManagementResponseSchema.parse(roster).members).toHaveLength(1);
    const { workspaceId: _workspace, ...withoutWorkspace } = roster;
    expect(memberManagementResponseSchema.safeParse(withoutWorkspace).success).toBe(false);
    const { writesEnabled: _gate, ...withoutGate } = roster;
    expect(memberManagementResponseSchema.safeParse(withoutGate).success).toBe(false);
    expect(managedMemberSchema.safeParse({ ...MEMBER, role: 'god' }).success).toBe(false);
    const { canRemove: _omitted, ...withoutCapability } = MEMBER;
    expect(managedMemberSchema.safeParse(withoutCapability).success).toBe(false);
  });

  it('refuses a roster that offers any change while the write gate is off, and accepts one that offers none', () => {
    const closed = { workspaceId: ID, currentMemberId: ID, writesEnabled: false };
    expect(memberManagementResponseSchema.safeParse({ ...closed, members: [MEMBER] }).success).toBe(
      false
    );
    expect(
      memberManagementResponseSchema.safeParse({
        ...closed,
        members: [{ ...MEMBER, assignableRoles: [] }],
      }).success
    ).toBe(false);
    expect(
      memberManagementResponseSchema.safeParse({
        ...closed,
        members: [{ ...MEMBER, assignableRoles: [], canRemove: false }],
      }).success
    ).toBe(true);
  });

  it('accepts a role change body only with a known role and a version, and no extra field', () => {
    const valid = { role: WorkspaceRole.MODERATOR, expectedVersion: '1' };
    expect(changeMemberRoleInputSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [
      { role: 'god', expectedVersion: '1' },
      { role: WorkspaceRole.MODERATOR },
      { ...valid, expectedVersion: 'x' },
      { ...valid, userId: ID },
    ]) {
      expect(changeMemberRoleInputSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('accepts a removal body only with a version, and no extra field', () => {
    expect(removeMemberInputSchema.safeParse({ expectedVersion: '1' }).success).toBe(true);
    expect(removeMemberInputSchema.safeParse({}).success).toBe(false);
    expect(removeMemberInputSchema.safeParse({ expectedVersion: '1', role: 'owner' }).success).toBe(
      false
    );
  });

  it('parses the success bodies and refuses an unknown removal outcome', () => {
    expect(
      changeMemberRoleResponseSchema.safeParse({
        member: { id: ID, role: WorkspaceRole.OWNER, version: '2' },
        previousRole: WorkspaceRole.ADMIN,
        replayed: true,
      }).success
    ).toBe(true);
    expect(
      removeMemberResponseSchema.safeParse({ memberId: ID, outcome: 'left', replayed: false })
        .success
    ).toBe(true);
    expect(
      removeMemberResponseSchema.safeParse({ memberId: ID, outcome: 'banned', replayed: false })
        .success
    ).toBe(false);
  });
});
