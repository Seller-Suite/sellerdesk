import {
  customerSummarySchema,
  cursorSchema,
  INBOX_COUNT_CAP,
  inboxCountsSchema,
  retryMessageInputSchema,
  sendMessageInputSchema,
  sendMessageResultSchema,
  timelineItemSchema,
  windowInfoSchema,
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

  it('keeps exact totals above the badge cap', () => {
    expect(inboxCountsSchema.parse({ ...valid, all: 203, resolved: 101 }).all).toBe(203);
  });

  it('rejects counts over the cap, negative or fractional counts', () => {
    expect(inboxCountsSchema.safeParse({ ...valid, unread: INBOX_COUNT_CAP + 1 }).success).toBe(
      false
    );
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
    expect(
      timelineItemSchema.safeParse({
        kind: 'event',
        event: {
          id: UUID,
          eventType: 'linked',
          subjectType: 'customer',
          subjectId: null,
          actorMemberId: null,
          occurredAt: '2026-01-01T00:00:00Z',
        },
      }).success
    ).toBe(true);
    expect(timelineItemSchema.safeParse({ kind: 'note' }).success).toBe(false);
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

describe('send and retry schemas', () => {
  const clientMessageId = '5b2f0c1e-8a43-4c1f-9d57-3a6f2f0a1b11';
  it('accepts text or a template and defaults the optional fields', () => {
    expect(sendMessageInputSchema.parse({ clientMessageId, text: 'Hello' })).toEqual({
      clientMessageId,
      isPrivate: false,
      text: 'Hello',
    });
    expect(
      sendMessageInputSchema.parse({ clientMessageId, text: 'Note', isPrivate: true }).isPrivate
    ).toBe(true);
    expect(
      sendMessageInputSchema.parse({
        clientMessageId,
        template: { name: 'welcome', language: 'en' },
      })
    ).toEqual({
      clientMessageId,
      isPrivate: false,
      template: { name: 'welcome', language: 'en', params: [] },
    });
  });
  it.each([
    [{ clientMessageId: 'x', text: 'Hi' }],
    [{ clientMessageId }],
    [{ clientMessageId, text: '   ' }],
    [{ clientMessageId, text: 'x'.repeat(10001) }],
    [{ clientMessageId, text: 'Hi {{name}}' }],
    [{ clientMessageId, text: 'Hi {% if %}' }],
    [{ clientMessageId, text: 'Hi', attachments: [] }],
    [{ clientMessageId, text: 'Hi', template: { name: 'a', language: 'en' } }],
    [{ clientMessageId, isPrivate: true, template: { name: 'a', language: 'en' } }],
  ])('rejects %j', (body) => {
    expect(sendMessageInputSchema.safeParse(body).success).toBe(false);
  });
  it('allows literal template markers in private notes only', () => {
    for (const text of ['Hi {{name}}', 'Hi {% if %}'])
      expect(
        sendMessageInputSchema.parse({ clientMessageId, isPrivate: true, text })
      ).toMatchObject({
        isPrivate: true,
        text,
      });
    expect(
      sendMessageInputSchema.safeParse({ clientMessageId, isPrivate: true, text: '   ' }).success
    ).toBe(false);
    expect(
      sendMessageInputSchema.safeParse({ clientMessageId, isPrivate: false, text: 'Hi {{name}}' })
        .success
    ).toBe(false);
    expect(retryMessageInputSchema.safeParse({ content: { text: 'Hi {{name}}' } }).success).toBe(
      false
    );
  });
  it('parses a retry with optional resupplied content', () => {
    expect(retryMessageInputSchema.parse({})).toEqual({ acknowledgeDuplicate: false });
    expect(
      retryMessageInputSchema.parse({ content: { text: 'Hello' }, acknowledgeDuplicate: true })
    ).toEqual({ content: { text: 'Hello' }, acknowledgeDuplicate: true });
    expect(retryMessageInputSchema.safeParse({ extra: 1 }).success).toBe(false);
  });
  it('describes a send result without provider identifiers', () => {
    const result = {
      id: clientMessageId,
      conversationId: clientMessageId,
      isPrivate: false,
      deliveryStatus: 'pending',
      retryEligible: false,
      partialDelivery: false,
      sendAbandoned: false,
    };
    expect(sendMessageResultSchema.parse({ ...result, providerMessageId: 'wamid' })).toEqual(
      result
    );
  });

  it('tells a private note from a provider send by isPrivate alone, never by a null state', () => {
    const note = {
      id: UUID,
      conversationId: UUID,
      isPrivate: true,
      deliveryStatus: null,
      retryEligible: false,
      partialDelivery: false,
      sendAbandoned: false,
    };
    expect(sendMessageResultSchema.parse(note)).toEqual(note);
    // A note carries no delivery state and offers nothing to retry.
    expect(sendMessageResultSchema.safeParse({ ...note, deliveryStatus: 'pending' }).success).toBe(
      false
    );
    expect(sendMessageResultSchema.safeParse({ ...note, retryEligible: true }).success).toBe(false);
    // A provider send always has a delivery state, and the discriminator is mandatory.
    expect(
      sendMessageResultSchema.safeParse({ ...note, isPrivate: false, deliveryStatus: null }).success
    ).toBe(false);
    const { isPrivate: _omitted, ...withoutDiscriminator } = note;
    expect(sendMessageResultSchema.safeParse(withoutDiscriminator).success).toBe(false);
  });
});
