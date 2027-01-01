import {
  WorkspaceRole,
  actorBoundAssignmentRequestSchema,
  actorBoundAssignmentChangeRequestSchema,
  actorBoundAssignmentResponseSchema,
  actorBoundAssignmentRosterResponseSchema,
  assignConversationInputSchema,
  assignConversationResultSchema,
  canChangeConversationAssignment,
  conversationAssignmentSchema,
  isAssignableMemberRole,
  isAssignmentResultForRequest,
  permissionsForRole,
  workspaceMembersResponseSchema,
} from '../src';

const MEMBER_ID = '8f14e45f-ceea-467f-a0e6-7b1f6c5d7b11';
const CONVERSATION_ID = '4a8a08f0-9d3b-4f4a-8a58-6f1f1c9d2e22';

describe('canChangeConversationAssignment', () => {
  it.each(Object.values(WorkspaceRole))('follows inbox.reply for the %s role', (role) => {
    expect(canChangeConversationAssignment(permissionsForRole(role))).toBe(true);
  });

  it('refuses a caller whose permissions lack inbox.reply', () => {
    expect(canChangeConversationAssignment(['inbox.read', 'members.view'])).toBe(false);
    expect(canChangeConversationAssignment([])).toBe(false);
  });
});

describe('isAssignableMemberRole', () => {
  it.each(Object.values(WorkspaceRole))('lets the %s role receive conversations', (role) => {
    expect(isAssignableMemberRole(role)).toBe(true);
  });
});

describe('assignConversationInputSchema', () => {
  it('accepts an assignee or null together with the revision the caller saw', () => {
    expect(
      assignConversationInputSchema.parse({
        assigneeMemberId: MEMBER_ID,
        expectedAssignmentRevision: 0,
      })
    ).toEqual({ assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: 0 });
    expect(
      assignConversationInputSchema.parse({ assigneeMemberId: null, expectedAssignmentRevision: 7 })
    ).toEqual({ assigneeMemberId: null, expectedAssignmentRevision: 7 });
  });

  it.each([
    ['a missing revision', { assigneeMemberId: MEMBER_ID }],
    ['a missing assignee', { expectedAssignmentRevision: 0 }],
    ['a non-uuid assignee', { assigneeMemberId: 'me', expectedAssignmentRevision: 0 }],
    ['an empty string assignee', { assigneeMemberId: '', expectedAssignmentRevision: 0 }],
    ['a negative revision', { assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: -1 }],
    ['a fractional revision', { assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: 1.5 }],
    ['a string revision', { assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: '1' }],
    [
      'the retired expected-assignee-id field',
      {
        assigneeMemberId: MEMBER_ID,
        expectedAssignmentRevision: 0,
        expectedAssigneeMemberId: null,
      },
    ],
    [
      'an unknown field such as a role',
      { assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: 0, role: 'admin' },
    ],
  ])('rejects %s', (_label, body) => {
    expect(assignConversationInputSchema.safeParse(body).success).toBe(false);
  });
});

describe('conversation assignment results', () => {
  const assignment = {
    conversationId: CONVERSATION_ID,
    assigneeMemberId: null,
    assignmentRevision: 3,
  };

  it('parses the assignment read model and the change result', () => {
    expect(conversationAssignmentSchema.parse(assignment)).toEqual(assignment);
    expect(assignConversationResultSchema.parse({ ...assignment, changed: false })).toEqual({
      ...assignment,
      changed: false,
    });
  });

  it('accepts revision zero for a never-assigned conversation', () => {
    expect(
      conversationAssignmentSchema.parse({ ...assignment, assignmentRevision: 0 })
        .assignmentRevision
    ).toBe(0);
  });

  it.each([
    ['a negative revision', { ...assignment, assignmentRevision: -1 }],
    ['the retired version field', { ...assignment, version: 3 }],
    ['an internal previous-assignee field', { ...assignment, previousAssigneeMemberId: MEMBER_ID }],
    ['a missing revision', { conversationId: CONVERSATION_ID, assigneeMemberId: null }],
  ])('rejects %s on the read model', (_label, body) => {
    expect(conversationAssignmentSchema.safeParse(body).success).toBe(false);
  });

  it('rejects a missing changed flag and extra fields on the change result', () => {
    expect(assignConversationResultSchema.safeParse(assignment).success).toBe(false);
    expect(
      assignConversationResultSchema.safeParse({
        ...assignment,
        changed: true,
        previousAssigneeMemberId: MEMBER_ID,
      }).success
    ).toBe(false);
  });
});

describe('workspaceMembersResponseSchema', () => {
  const member = {
    id: MEMBER_ID,
    displayName: 'Asha',
    role: WorkspaceRole.AGENT,
    joinedAt: '2026-05-01T10:00:00.000Z',
  };

  it('parses the member list the server returns', () => {
    expect(workspaceMembersResponseSchema.parse({ members: [member] })).toEqual({
      members: [member],
    });
  });

  it('rejects a member with an unknown role', () => {
    expect(
      workspaceMembersResponseSchema.safeParse({ members: [{ ...member, role: 'viewer' }] }).success
    ).toBe(false);
  });
});

describe('isAssignmentResultForRequest', () => {
  const OTHER_MEMBER_ID = '2b8a0e15-0a58-4e37-9c3c-2f1d5e7a9b33';
  const request = {
    conversationId: CONVERSATION_ID,
    assigneeMemberId: MEMBER_ID,
    expectedAssignmentRevision: 4,
  };
  const result = {
    conversationId: CONVERSATION_ID,
    assigneeMemberId: MEMBER_ID,
    assignmentRevision: 5,
    changed: true,
  };

  it('accepts a change that moved the revision by exactly one', () => {
    expect(isAssignmentResultForRequest(request, result)).toBe(true);
  });

  it('accepts a no-op that reports the stored revision, which may be newer than the one the caller saw', () => {
    expect(
      isAssignmentResultForRequest(request, { ...result, changed: false, assignmentRevision: 4 })
    ).toBe(true);
    expect(
      isAssignmentResultForRequest(request, { ...result, changed: false, assignmentRevision: 9 })
    ).toBe(true);
  });

  it('accepts an unassignment answered with a null handler, and ids in another letter case', () => {
    expect(
      isAssignmentResultForRequest(
        { ...request, assigneeMemberId: null },
        { ...result, assigneeMemberId: null }
      )
    ).toBe(true);
    expect(
      isAssignmentResultForRequest(request, {
        ...result,
        conversationId: CONVERSATION_ID.toUpperCase(),
        assigneeMemberId: MEMBER_ID.toUpperCase(),
      })
    ).toBe(true);
  });

  it.each([
    ['another conversation', { conversationId: OTHER_MEMBER_ID }],
    ['another handler', { assigneeMemberId: OTHER_MEMBER_ID }],
    ['no handler when one was requested', { assigneeMemberId: null }],
    ['a change that skipped a revision', { assignmentRevision: 6 }],
    ['a change that did not move the revision', { assignmentRevision: 4 }],
    ['a no-op reporting an older revision', { changed: false, assignmentRevision: 3 }],
  ])('refuses %s', (_label, override) => {
    expect(isAssignmentResultForRequest(request, { ...result, ...override })).toBe(false);
  });

  it('refuses a handler answer when unassignment was requested', () => {
    expect(isAssignmentResultForRequest({ ...request, assigneeMemberId: null }, result)).toBe(
      false
    );
  });
});

describe('actor-bound assignment projections', () => {
  const assignment = {
    conversationId: CONVERSATION_ID,
    assigneeMemberId: null,
    assignmentRevision: 0,
  };
  const proof = { workspaceId: MEMBER_ID, memberId: CONVERSATION_ID };
  it('requires a strict expected member without caller role or identity override', () => {
    expect(
      actorBoundAssignmentRequestSchema.safeParse({ expectedMemberId: MEMBER_ID }).success
    ).toBe(true);
    expect(
      actorBoundAssignmentRequestSchema.safeParse({
        expectedMemberId: MEMBER_ID,
        userId: MEMBER_ID,
      }).success
    ).toBe(false);
    expect(
      actorBoundAssignmentChangeRequestSchema.safeParse({
        assigneeMemberId: null,
        expectedAssignmentRevision: 0,
      }).success
    ).toBe(false);
  });
  it('requires the exact workspace and actor attestation and excludes unknown fields', () => {
    expect(actorBoundAssignmentResponseSchema.safeParse({ ...proof, assignment }).success).toBe(
      true
    );
    expect(
      actorBoundAssignmentResponseSchema.safeParse({ workspaceId: MEMBER_ID, assignment }).success
    ).toBe(false);
    const member = {
      id: MEMBER_ID,
      displayName: 'Seller',
      role: WorkspaceRole.AGENT,
      joinedAt: '2026-05-01T10:00:00.000Z',
    };
    expect(
      actorBoundAssignmentRosterResponseSchema.safeParse({
        ...proof,
        conversationId: CONVERSATION_ID,
        members: [member],
      }).success
    ).toBe(true);
    expect(
      actorBoundAssignmentRosterResponseSchema.safeParse({
        ...proof,
        conversationId: CONVERSATION_ID,
        members: [{ ...member, email: 'seller@example.test' }],
      }).success
    ).toBe(false);
  });
});
