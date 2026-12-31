import { countCodePoints } from '../src/customerDirectory';
import {
  INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH,
  INBOX_CHANNEL_ROSTER_MAX_LIMIT,
  inboxChannelRosterItemSchema,
  inboxChannelRosterPageSchema,
  inboxChannelRosterQuerySchema,
  inboxChannelRosterRequestSchema,
} from '../src/inboxChannelRoster';

const WORKSPACE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const channel = {
  id: CHANNEL_ID,
  type: 'whatsapp',
  displayName: 'TEST-ONLY Shop',
  status: 'connected',
};

describe('inboxChannelRosterItemSchema', () => {
  it('accepts exactly the four public fields', () => {
    expect(inboxChannelRosterItemSchema.parse(channel)).toEqual(channel);
  });

  it.each([
    { providerIdentityRef: 'x' },
    { wabaId: 'x' },
    { handle: '@x' },
    { statusReason: 'x' },
    { qualityRating: 'x' },
    { createdAt: '2026-01-01T00:00:00.000Z' },
    { version: 1 },
  ])('refuses a channel that carries %p', (extra) => {
    expect(inboxChannelRosterItemSchema.safeParse({ ...channel, ...extra }).success).toBe(false);
  });

  it('counts the display name in code points, like the database check, not UTF-16 units', () => {
    const accept = (displayName: string) =>
      inboxChannelRosterItemSchema.safeParse({ ...channel, displayName }).success;
    const emoji = '\u{1F600}';
    // 120 emoji are 240 UTF-16 units but exactly 120 code points: the database accepts them, so the contract must.
    const longest = emoji.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH);
    expect(longest.length).toBe(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH * 2);
    expect(countCodePoints(longest)).toBe(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH);
    expect(accept(longest)).toBe(true);
    expect(accept(emoji.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH + 1))).toBe(false);
    // Mixed BMP, astral and combining characters (a variation selector, math letters, Devanagari) count per code point.
    expect(
      accept('Caf\u00e9 \u{1F6CD}\uFE0F \u{1D49C}\u{1D49D} \u0928\u092E\u0938\u094D\u0924\u0947')
    ).toBe(true);
    expect(accept('a'.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH))).toBe(true);
    expect(accept('a'.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH + 1))).toBe(false);
    expect(accept('a'.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH - 1) + emoji)).toBe(true);
    expect(accept('a'.repeat(INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH) + emoji)).toBe(false);
    expect(accept('')).toBe(false);
  });

  it.each([
    { id: 'nope' },
    { type: 'telegram' },
    { status: 'paused' },
    { displayName: '' },
    { displayName: 'x'.repeat(121) },
    { displayName: '\u{1F600}'.repeat(121) },
  ])('refuses an invalid field %p', (override) => {
    expect(inboxChannelRosterItemSchema.safeParse({ ...channel, ...override }).success).toBe(false);
  });
});

describe('inboxChannelRosterPageSchema', () => {
  const page = { workspaceId: WORKSPACE_ID, items: [channel], cursor: null };

  it('accepts a page naming its workspace, and refuses a missing workspace or an extra field', () => {
    expect(inboxChannelRosterPageSchema.parse(page)).toEqual(page);
    expect(inboxChannelRosterPageSchema.safeParse({ items: [], cursor: null }).success).toBe(false);
    expect(inboxChannelRosterPageSchema.safeParse({ ...page, counts: {} }).success).toBe(false);
  });

  it('bounds the page and the cursor', () => {
    const full = Array.from({ length: INBOX_CHANNEL_ROSTER_MAX_LIMIT }, () => channel);
    expect(inboxChannelRosterPageSchema.safeParse({ ...page, items: full }).success).toBe(true);
    expect(
      inboxChannelRosterPageSchema.safeParse({ ...page, items: [...full, channel] }).success
    ).toBe(false);
    expect(
      inboxChannelRosterPageSchema.safeParse({ ...page, cursor: 'not a token!' }).success
    ).toBe(false);
    expect(
      inboxChannelRosterPageSchema.safeParse({ ...page, cursor: 'a'.repeat(513) }).success
    ).toBe(false);
  });
});

describe('inboxChannelRosterQuerySchema', () => {
  it('accepts a bounded limit and a cursor as query strings, and nothing else', () => {
    expect(inboxChannelRosterQuerySchema.parse({})).toEqual({});
    expect(inboxChannelRosterQuerySchema.parse({ limit: '50', cursor: 'abc_DEF-123' })).toEqual({
      limit: 50,
      cursor: 'abc_DEF-123',
    });
    for (const bad of [
      { limit: '0' },
      { limit: '51' },
      { limit: '99' },
      { limit: '1.5' },
      { limit: '-1' },
      { limit: 'abc' },
      { limit: ['1', '2'] },
      { cursor: 'a'.repeat(257) },
      { cursor: 'not a token!' },
      { channelId: CHANNEL_ID },
      { q: 'x' },
      { workspaceId: WORKSPACE_ID },
    ]) {
      expect(inboxChannelRosterQuerySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('inboxChannelRosterRequestSchema', () => {
  it('defaults to the largest page and refuses anything unsupported before it is sent', () => {
    expect(inboxChannelRosterRequestSchema.parse({})).toEqual({
      limit: INBOX_CHANNEL_ROSTER_MAX_LIMIT,
    });
    expect(inboxChannelRosterRequestSchema.parse({ limit: 3, cursor: 'abc' })).toEqual({
      limit: 3,
      cursor: 'abc',
    });
    for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { channelId: CHANNEL_ID }]) {
      expect(inboxChannelRosterRequestSchema.safeParse(bad).success).toBe(false);
    }
  });
});
