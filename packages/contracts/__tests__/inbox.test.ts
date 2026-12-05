import {
  createWorkspaceInputSchema,
  customerSummarySchema,
  cursorSchema,
  INBOX_COUNT_CAP,
  inboxCountsSchema,
  timelineItemSchema,
  windowInfoSchema,
  WORKSPACE_NAME_MAX_LENGTH,
  workspaceListItemSchema,
  workspaceMemberSchema,
  workspaceSchema,
} from '../src';

const UUID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';

describe('cursorSchema', () => {
  it('accepts base64url and rejects other text', () => {
    expect(cursorSchema.safeParse('eyJzIjoxMn0').success).toBe(true);
    expect(cursorSchema.safeParse('has space').success).toBe(false);
    expect(cursorSchema.safeParse('').success).toBe(false);
    expect(cursorSchema.safeParse('a'.repeat(513)).success).toBe(false);
  });
});

describe('workspaceSchema', () => {
  it('parses a workspace with the caller role and timezone', () => {
    expect(
      workspaceSchema.parse({ id: UUID, name: 'Acme', timezone: 'Asia/Kolkata', role: 'owner' })
    ).toEqual({ id: UUID, name: 'Acme', timezone: 'Asia/Kolkata', role: 'owner' });
  });

  it('rejects an unknown role, a bad id and an empty name', () => {
    const valid = { id: UUID, name: 'Acme', timezone: 'Asia/Kolkata', role: 'owner' };
    expect(workspaceSchema.safeParse({ ...valid, role: 'superuser' }).success).toBe(false);
    expect(workspaceSchema.safeParse({ ...valid, id: 'x' }).success).toBe(false);
    expect(workspaceSchema.safeParse({ ...valid, name: '' }).success).toBe(false);
  });
});

describe('inboxCountsSchema', () => {
  const valid = { all: 3, unread: 1, needsAction: 0, resolved: 2, currentMemberId: UUID };

  it('parses counts up to the cap', () => {
    expect(inboxCountsSchema.parse({ ...valid, all: INBOX_COUNT_CAP }).all).toBe(100);
  });

  it('rejects counts over the cap, negative or fractional counts', () => {
    expect(inboxCountsSchema.safeParse({ ...valid, all: INBOX_COUNT_CAP + 1 }).success).toBe(false);
    expect(inboxCountsSchema.safeParse({ ...valid, unread: -1 }).success).toBe(false);
    expect(inboxCountsSchema.safeParse({ ...valid, resolved: 1.5 }).success).toBe(false);
  });
});

describe('windowInfoSchema', () => {
  it('parses each state and a null deadline', () => {
    expect(
      windowInfoSchema.parse({ state: 'closing_soon', expiresAt: '2026-12-05T10:00:00.000Z' }).state
    ).toBe('closing_soon');
    expect(windowInfoSchema.parse({ state: 'expired', expiresAt: null }).expiresAt).toBeNull();
  });

  it('rejects an unknown state and a non-ISO deadline', () => {
    expect(windowInfoSchema.safeParse({ state: 'later', expiresAt: null }).success).toBe(false);
    expect(windowInfoSchema.safeParse({ state: 'open', expiresAt: 'tomorrow' }).success).toBe(
      false
    );
  });
});

describe('DTO stubs', () => {
  it('keeps the customer summary free of a balance field', () => {
    expect(Object.keys(customerSummarySchema.shape)).not.toContain('balance');
  });

  it('accepts only message and event timeline kinds', () => {
    expect(timelineItemSchema.safeParse({ kind: 'event' }).success).toBe(true);
    expect(timelineItemSchema.safeParse({ kind: 'note' }).success).toBe(false);
  });
});

describe('createWorkspaceInputSchema', () => {
  it('trims the name and leaves the timezone optional', () => {
    expect(createWorkspaceInputSchema.parse({ name: '  Acme  ' })).toEqual({ name: 'Acme' });
  });

  it('accepts a known timezone and rejects an unknown one', () => {
    expect(
      createWorkspaceInputSchema.safeParse({ name: 'Acme', timezone: 'Asia/Kolkata' }).success
    ).toBe(true);
    expect(
      createWorkspaceInputSchema.safeParse({ name: 'Acme', timezone: 'Mars/Olympus' }).success
    ).toBe(false);
  });

  it('rejects a blank name and a name over the limit', () => {
    expect(createWorkspaceInputSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(
      createWorkspaceInputSchema.safeParse({ name: 'x'.repeat(WORKSPACE_NAME_MAX_LENGTH) }).success
    ).toBe(true);
    expect(
      createWorkspaceInputSchema.safeParse({ name: 'x'.repeat(WORKSPACE_NAME_MAX_LENGTH + 1) })
        .success
    ).toBe(false);
  });
});

describe('workspaceListItemSchema', () => {
  const item = {
    id: UUID,
    name: 'Acme',
    timezone: 'Asia/Kolkata',
    role: 'agent',
    permissions: ['inbox.read'],
  };

  it('parses a workspace with the caller permissions', () => {
    expect(workspaceListItemSchema.parse(item)).toEqual(item);
  });

  it('rejects a permission outside the registry', () => {
    expect(workspaceListItemSchema.safeParse({ ...item, permissions: ['root'] }).success).toBe(
      false
    );
  });
});

describe('workspaceMemberSchema', () => {
  it('parses a member and rejects an unknown role', () => {
    const member = {
      id: UUID,
      displayName: 'Asha',
      role: 'owner',
      joinedAt: '2026-12-05T10:00:00.000Z',
    };
    expect(workspaceMemberSchema.parse(member)).toEqual(member);
    expect(workspaceMemberSchema.safeParse({ ...member, role: 'root' }).success).toBe(false);
  });
});
