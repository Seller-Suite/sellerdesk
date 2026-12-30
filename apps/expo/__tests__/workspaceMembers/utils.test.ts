import { ApiError } from '@repo/api-client';
import { MEMBER_ADMIN_ERROR_CODES, WorkspaceRole, type ManagedMember } from '@repo/contracts';

import { MEMBERS_COPY, MEMBER_MANAGEMENT_QUERY_KEY } from '@/workspaceMembers/constants';
import {
  describeMemberFailure,
  formatJoinedDate,
  hasAnyAction,
  isAccessDenied,
  isWorkspaceAccessLost,
  memberManagementKey,
  memberManagementScopeKey,
  toChangePayload,
} from '@/workspaceMembers/utils';

const MEMBER: ManagedMember = {
  id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  displayName: 'Synthetic Member',
  role: WorkspaceRole.AGENT,
  joinedAt: '2026-12-01T10:00:00.000Z',
  version: '77',
  isCurrent: false,
  assignableRoles: [],
  canRemove: false,
};

describe('memberManagementKey', () => {
  it('puts the authorization scope and the mounted view in the key so no roster is reused across them', () => {
    expect(memberManagementKey('scope-1', 'mount-1')).toEqual([
      MEMBER_MANAGEMENT_QUERY_KEY,
      'scope-1',
      'mount-1',
    ]);
    expect(memberManagementKey('scope-1', 'mount-1')).not.toEqual(
      memberManagementKey('scope-2', 'mount-1')
    );
    expect(memberManagementKey('scope-1', 'mount-1')).not.toEqual(
      memberManagementKey('scope-1', 'mount-2')
    );
    expect(memberManagementKey('scope-1', 'mount-1').slice(0, 2)).toEqual(
      memberManagementScopeKey('scope-1')
    );
  });
});

describe('describeMemberFailure', () => {
  const failure = (status: number, code: string) =>
    describeMemberFailure(new ApiError(status, code, 'TEST-ONLY'));

  it.each([
    [409, MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT, MEMBERS_COPY.versionConflict, true],
    [409, MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED, MEMBERS_COPY.lastOwner, true],
    [403, 'forbidden', MEMBERS_COPY.forbidden, true],
    [404, 'not_found', MEMBERS_COPY.notFound, true],
    [409, 'idempotency_conflict', MEMBERS_COPY.keyConflict, true],
    [404, 'workspace_not_found', MEMBERS_COPY.deniedDescription, false],
    [503, 'service_unavailable', MEMBERS_COPY.unavailable, false],
    [500, 'internal_error', MEMBERS_COPY.changeFailed, false],
  ])('maps HTTP %i %s to plain words', (status, code, message, refreshed) => {
    expect(failure(status, code)).toEqual({ message, refreshed });
  });

  it('treats a non-API failure as a connection problem', () => {
    expect(describeMemberFailure(new TypeError('Network request failed'))).toEqual({
      message: MEMBERS_COPY.networkFailed,
      refreshed: false,
    });
  });
});

describe('isAccessDenied', () => {
  it('is true only for refusals that mean the team cannot be seen', () => {
    for (const status of [401, 403, 404]) {
      expect(isAccessDenied(new ApiError(status, 'x', 'x'))).toBe(true);
    }
    expect(isAccessDenied(new ApiError(500, 'x', 'x'))).toBe(false);
    expect(isAccessDenied(new Error('offline'))).toBe(false);
  });
});

describe('isWorkspaceAccessLost', () => {
  it('is true only when the workspace itself is gone for this person, not for one missing member', () => {
    expect(isWorkspaceAccessLost(new ApiError(401, 'unauthorized', 'x'))).toBe(true);
    expect(isWorkspaceAccessLost(new ApiError(404, 'workspace_not_found', 'x'))).toBe(true);
    expect(isWorkspaceAccessLost(new ApiError(404, 'not_found', 'x'))).toBe(false);
    expect(isWorkspaceAccessLost(new ApiError(403, 'forbidden', 'x'))).toBe(false);
    expect(isWorkspaceAccessLost(new Error('offline'))).toBe(false);
  });
});

describe('hasAnyAction', () => {
  it('is false for a list where nothing can be done to anyone else', () => {
    expect(hasAnyAction(true, [MEMBER, { ...MEMBER, isCurrent: true, canRemove: true }])).toBe(
      false
    );
  });

  it('is true when a role can be assigned or someone else can be removed', () => {
    expect(hasAnyAction(true, [{ ...MEMBER, assignableRoles: [WorkspaceRole.MODERATOR] }])).toBe(
      true
    );
    expect(hasAnyAction(true, [{ ...MEMBER, canRemove: true }])).toBe(true);
  });

  it('is false while writes are disabled, whatever the members carry', () => {
    expect(
      hasAnyAction(false, [
        { ...MEMBER, assignableRoles: [WorkspaceRole.MODERATOR], canRemove: true },
      ])
    ).toBe(false);
  });
});

describe('toChangePayload', () => {
  it('identifies one intended change by kind, member, version and role', () => {
    const role = toChangePayload({ kind: 'role', member: MEMBER, role: WorkspaceRole.MODERATOR });
    expect(role).toEqual({
      kind: 'role',
      memberId: MEMBER.id,
      version: '77',
      role: WorkspaceRole.MODERATOR,
    });
    expect(toChangePayload({ kind: 'remove', member: MEMBER })).toEqual({
      kind: 'remove',
      memberId: MEMBER.id,
      version: '77',
    });
  });
});

describe('formatJoinedDate', () => {
  it('formats the date for the seller', () => {
    expect(formatJoinedDate('2026-12-01T10:00:00.000Z')).toMatch(/2026/);
  });
});
