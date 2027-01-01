import { ApiError } from '@repo/api-client';
import { WorkspaceRole, type WorkspaceMember } from '@repo/contracts';

import {
  assignableMembersQueryKey,
  assignmentQueryKey,
  buildAssigneeRows,
  describeAssignmentError,
} from '@/inbox/assignment/utils';

const ME = '11111111-1111-4111-8111-111111111111';
const ASHA = '22222222-2222-4222-8222-222222222222';
const RAVI = '33333333-3333-4333-8333-333333333333';
const GONE = '44444444-4444-4444-8444-444444444444';

const member = (id: string, displayName: string, role: WorkspaceRole): WorkspaceMember => ({
  id,
  displayName,
  role,
  joinedAt: '2026-05-01T10:00:00.000Z',
});
const members = [
  member(RAVI, 'Ravi', WorkspaceRole.ADMIN),
  member(ME, 'Zed', WorkspaceRole.AGENT),
  member(ASHA, 'Asha', WorkspaceRole.MODERATOR),
];

describe('query keys', () => {
  const parts = { scopeKey: 's1', instance: 'i1', workspaceId: 'w1', conversationId: 'c1' };

  it('carry the access scope, the sheet instance, the workspace and the conversation', () => {
    expect(assignmentQueryKey(parts)).toEqual(['inboxAssignment', 's1', 'i1', 'w1', 'c1']);
    expect(assignableMembersQueryKey(parts)).toEqual(['inboxAssignableMembers', 's1', 'i1', 'w1']);
  });

  it('differ whenever the scope, the instance, the workspace or the conversation differs', () => {
    const variants = [
      { ...parts, scopeKey: 's2' },
      { ...parts, instance: 'i2' },
      { ...parts, workspaceId: 'w2' },
      { ...parts, conversationId: 'c2' },
    ];
    for (const variant of variants) {
      expect(assignmentQueryKey(variant)).not.toEqual(assignmentQueryKey(parts));
    }
    for (const variant of variants.slice(0, 3)) {
      expect(assignableMembersQueryKey(variant)).not.toEqual(assignableMembersQueryKey(parts));
    }
  });
});

describe('buildAssigneeRows', () => {
  it('lists unassigned first, then the caller, then the rest by name', () => {
    const rows = buildAssigneeRows(members, null, ME);
    expect(rows.map((row) => row.title)).toEqual(['Unassigned', 'Zed', 'Asha', 'Ravi']);
    expect(rows[1]).toMatchObject({ subtitle: 'You, Agent', memberId: ME });
    expect(rows[3]).toMatchObject({ subtitle: 'Admin' });
    expect(rows.map((row) => row.selected)).toEqual([true, false, false, false]);
  });

  it('marks only the current assignee as selected', () => {
    const rows = buildAssigneeRows(members, ASHA, ME);
    expect(rows.filter((row) => row.selected).map((row) => row.memberId)).toEqual([ASHA]);
  });

  it('keeps a former member visible but not choosable while they still hold the conversation', () => {
    const rows = buildAssigneeRows(members, GONE, ME);
    const former = rows.at(-1);
    expect(former).toMatchObject({
      memberId: GONE,
      title: 'Former team member',
      selected: true,
      isUnavailable: true,
    });
    expect(rows.filter((row) => row.selected)).toHaveLength(1);
    expect(rows.some((row) => row.title === 'Unassigned' && row.selected)).toBe(false);
  });

  it('never leaks the former member id into the visible text', () => {
    const rows = buildAssigneeRows([], GONE, ME);
    expect(rows.map((row) => row.title + row.subtitle).join(' ')).not.toContain(GONE);
  });
});

describe('describeAssignmentError', () => {
  it.each([
    ['assignment_conflict', 'Someone just changed this conversation.'],
    ['assignee_unavailable', 'That person is no longer available.'],
    ['forbidden', 'You do not have permission to change assignments.'],
    ['conversation_not_found', 'This conversation is no longer available.'],
  ])('explains the %s refusal', (code, text) => {
    expect(describeAssignmentError(new ApiError(409, code, 'Server text.'))).toContain(text);
  });

  it('reports uncertainty and requires a fresh assignment review for other API errors and unknown failures', () => {
    expect(describeAssignmentError(new ApiError(500, 'internal_error', 'x'))).toContain(
      'could not verify'
    );
    expect(describeAssignmentError(new TypeError('Network request failed'))).toContain(
      'could not verify'
    );
  });
});
