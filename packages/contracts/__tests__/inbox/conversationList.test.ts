import {
  INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT,
  INBOX_CURSOR_MAX_LENGTH,
  INBOX_SEARCH_MAX_LENGTH,
  InboxTab,
  inboxConversationSearchRequestSchema,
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

describe('inboxConversationSearchRequestSchema', () => {
  const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const CURSOR = 'abc_DEF-123';

  it('trims the term, defaults the limit, and leaves every optional filter out', () => {
    const parsed = inboxConversationSearchRequestSchema.parse({ q: '  asha  ' });
    expect(parsed).toEqual({ q: 'asha', limit: INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT });
    expect(parsed).not.toHaveProperty('cursor');
    expect(parsed).not.toHaveProperty('from');
  });

  it('accepts every supported key together', () => {
    expect(
      inboxConversationSearchRequestSchema.parse({
        q: '+91 98765',
        limit: 5,
        cursor: CURSOR,
        tab: InboxTab.NEEDS_ACTION,
        channelId: CHANNEL_ID,
        from: '2026-01-01',
        to: '2026-01-02',
      })
    ).toEqual({
      q: '+91 98765',
      limit: 5,
      cursor: CURSOR,
      tab: 'needs_action',
      channelId: CHANNEL_ID,
      from: '2026-01-01',
      to: '2026-01-02',
    });
  });

  it('keeps the term length bounds after trimming', () => {
    expect(inboxConversationSearchRequestSchema.safeParse({ q: ' ab ' }).success).toBe(false);
    expect(inboxConversationSearchRequestSchema.safeParse({ q: 'abc' }).success).toBe(true);
    expect(
      inboxConversationSearchRequestSchema.safeParse({ q: 'a'.repeat(INBOX_SEARCH_MAX_LENGTH) })
        .success
    ).toBe(true);
    expect(
      inboxConversationSearchRequestSchema.safeParse({ q: 'a'.repeat(INBOX_SEARCH_MAX_LENGTH + 1) })
        .success
    ).toBe(false);
  });

  it.each(['ab\0c', '\0abc', 'abc\0'])('rejects a term with a NUL character (%j)', (q) => {
    expect(inboxConversationSearchRequestSchema.safeParse({ q }).success).toBe(false);
  });

  it('requires a term', () => {
    expect(inboxConversationSearchRequestSchema.safeParse({}).success).toBe(false);
    expect(inboxConversationSearchRequestSchema.safeParse({ q: 123 }).success).toBe(false);
  });

  it.each([{ from: '2026-01-01' }, { to: '2026-01-01' }, {}])(
    'accepts a missing or single date bound (%j)',
    (dates) => {
      expect(inboxConversationSearchRequestSchema.safeParse({ q: 'asha', ...dates }).success).toBe(
        true
      );
    }
  );

  it('accepts both dates when from is before to', () => {
    expect(
      inboxConversationSearchRequestSchema.safeParse({
        q: 'asha',
        from: '2026-01-01',
        to: '2026-01-02',
      }).success
    ).toBe(true);
  });

  it.each([
    ['equal', { from: '2026-01-01', to: '2026-01-01' }],
    ['reversed', { from: '2026-01-02', to: '2026-01-01' }],
  ])('rejects dates that are %s, on the to field', (_label, dates) => {
    const result = inboxConversationSearchRequestSchema.safeParse({ q: 'asha', ...dates });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['to']);
  });

  it.each([{ from: '2026-02-30' }, { to: '2026-01-01T00:00:00Z' }])(
    'rejects a date that is not a plain calendar date (%j)',
    (dates) => {
      expect(inboxConversationSearchRequestSchema.safeParse({ q: 'asha', ...dates }).success).toBe(
        false
      );
    }
  );

  it.each(['assigneeId', 'label', 'priority', 'status', 'unread', 'offset'])(
    'rejects the unknown or unsupported %s key instead of ignoring it',
    (key) => {
      expect(
        inboxConversationSearchRequestSchema.safeParse({ q: 'asha', [key]: 'x' }).success
      ).toBe(false);
    }
  );

  it.each([0, 101, 1.5, '5'])('rejects the limit %j', (limit) => {
    expect(inboxConversationSearchRequestSchema.safeParse({ q: 'asha', limit }).success).toBe(
      false
    );
  });

  it('rejects a made-up tab, a channel that is not a UUID, and a malformed or oversized cursor', () => {
    for (const bad of [
      { tab: 'open' },
      { channelId: 'x' },
      { cursor: 'not a token!' },
      { cursor: 'a'.repeat(INBOX_CURSOR_MAX_LENGTH + 1) },
    ])
      expect(inboxConversationSearchRequestSchema.safeParse({ q: 'asha', ...bad }).success).toBe(
        false
      );
  });
});
