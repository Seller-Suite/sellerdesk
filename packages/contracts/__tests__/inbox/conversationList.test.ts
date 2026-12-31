import {
  INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT,
  InboxTab,
  inboxConversationsPageSchema,
  inboxConversationsRequestSchema,
} from '../../src';

const MEMBER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

describe('inboxConversationsRequestSchema', () => {
  it('defaults to the standard page and accepts every supported key', () => {
    expect(inboxConversationsRequestSchema.parse({})).toEqual({
      limit: INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT,
    });
    expect(
      inboxConversationsRequestSchema.parse({
        tab: InboxTab.UNREAD,
        q: ' abc ',
        channelId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        from: '2026-01-01',
        to: '2026-01-02',
      })
    ).toMatchObject({ tab: 'unread', q: 'abc', from: '2026-01-01', to: '2026-01-02' });
  });

  it.each(['assigneeId', 'label', 'priority', 'status', 'unread'])('rejects the %s key', (key) => {
    expect(inboxConversationsRequestSchema.safeParse({ [key]: 'x' }).success).toBe(false);
  });

  it.each([
    { from: '2026-01-02', to: '2026-01-01' },
    { from: '2026-01-01', to: '2026-01-01' },
    { from: '2026-02-30' },
    { from: '2026-01-01T00:00:00Z' },
    { q: 'ab' },
  ])('rejects %j', (request) => {
    expect(inboxConversationsRequestSchema.safeParse(request).success).toBe(false);
  });
});

describe('inboxConversationsPageSchema', () => {
  it('requires the items, a nullable cursor and the counts', () => {
    const counts = { all: 0, unread: 0, needsAction: 0, resolved: 0, currentMemberId: MEMBER_ID };
    expect(
      inboxConversationsPageSchema.safeParse({ items: [], cursor: null, counts }).success
    ).toBe(true);
    expect(inboxConversationsPageSchema.safeParse({ items: [], counts }).success).toBe(false);
    expect(
      inboxConversationsPageSchema.safeParse({ items: [], cursor: 'not base64url!', counts })
        .success
    ).toBe(false);
  });
});
