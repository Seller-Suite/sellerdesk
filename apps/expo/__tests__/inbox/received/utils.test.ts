import { InboxTab } from '@repo/contracts';

import {
  dedupeTimelineNewestFirst,
  describeMessageKind,
  findNewestMessageId,
  formatConversationTime,
  formatMessageTime,
  maskPhone,
  resolveConversationName,
  resolveConversationPreview,
  resolveEmptyMessage,
} from '@/inbox/received/utils';

import { buildConversation, buildMessage, uuid } from '../../utils/fakeInboxServer';

const contact = { id: uuid(1), displayName: null, handle: null, phone: null };
const NOW = new Date('2026-12-30T12:00:00.000Z');

describe('maskPhone', () => {
  it('keeps only the last four digits', () => {
    expect(maskPhone('+91 99999 99999')).toBe('••••9999');
  });
  it('hides a number too short to partly show', () => {
    expect(maskPhone('123')).toBe('••••');
  });
});

describe('resolveConversationName', () => {
  it('prefers the customer, then the contact name, then the handle, then a masked number', () => {
    const base = { customer: null, contact };
    expect(
      resolveConversationName({ ...base, customer: { id: uuid(2), displayName: 'Asha' } })
    ).toBe('Asha');
    expect(
      resolveConversationName({ ...base, contact: { ...contact, displayName: 'A. R.' } })
    ).toBe('A. R.');
    expect(resolveConversationName({ ...base, contact: { ...contact, handle: '@asha' } })).toBe(
      '@asha'
    );
    expect(
      resolveConversationName({ ...base, contact: { ...contact, phone: '+919876543210' } })
    ).toBe('••••3210');
    expect(resolveConversationName(base)).toBe('Unknown contact');
  });
});

describe('resolveConversationPreview', () => {
  it('prefixes what the seller sent and labels non-text kinds', () => {
    expect(
      resolveConversationPreview({
        lastMessagePreview: 'Ok',
        lastMessageKind: 'text',
        lastMessageDirection: 'outgoing',
      })
    ).toBe('You: Ok');
    expect(
      resolveConversationPreview({
        lastMessagePreview: null,
        lastMessageKind: 'media',
        lastMessageDirection: 'incoming',
      })
    ).toBe('Media');
    expect(
      resolveConversationPreview({
        lastMessagePreview: null,
        lastMessageKind: null,
        lastMessageDirection: null,
      })
    ).toBe('');
  });
});

describe('describeMessageKind', () => {
  it.each([
    ['media', 'Media'],
    ['template', 'Template message'],
    ['location', 'Location'],
    ['contact_card', 'Contact card'],
    ['unsupported', 'This message type cannot be shown yet.'],
  ])('describes %s', (kind, label) => expect(describeMessageKind(kind)).toBe(label));
});

describe('time formatting', () => {
  it('shows the clock today, the weekday this week and the date after that, in the workspace zone', () => {
    expect(formatConversationTime('2026-12-30T10:00:00.000Z', NOW, 'Asia/Kolkata')).toMatch(
      /3:30\s?pm/i
    );
    expect(formatConversationTime('2026-12-27T10:00:00.000Z', NOW, 'Asia/Kolkata')).toBe('Sun');
    expect(formatConversationTime('2026-11-01T10:00:00.000Z', NOW, 'Asia/Kolkata')).toBe('1 Nov');
  });
  it('returns nothing for an invalid date and survives an unknown timezone', () => {
    expect(formatConversationTime('not-a-date', NOW, 'Asia/Kolkata')).toBe('');
    expect(formatMessageTime('not-a-date', 'Asia/Kolkata')).toBe('');
    expect(formatMessageTime('2026-12-30T10:00:00.000Z', 'Not/AZone')).not.toBe('');
  });
});

describe('resolveEmptyMessage', () => {
  it('words each tab differently', () => {
    const messages = Object.values(InboxTab).map(resolveEmptyMessage);
    expect(new Set(messages).size).toBe(4);
  });
});

describe('timeline helpers', () => {
  const conversationId = buildConversation(1).id;
  const newest = { kind: 'message' as const, message: buildMessage(2, conversationId) };
  const older = { kind: 'message' as const, message: buildMessage(1, conversationId) };
  const event = {
    kind: 'event' as const,
    event: {
      id: uuid(77),
      eventType: 'x',
      subjectType: 'conversation',
      subjectId: null,
      actorMemberId: null,
      occurredAt: '2026-12-30T10:00:00.000Z',
    },
  };
  it('drops duplicates across pages and keeps newest-first order', () => {
    expect(
      dedupeTimelineNewestFirst([
        [newest, event],
        [event, older],
      ])
    ).toEqual([newest, event, older]);
  });
  it('finds the newest message even behind an event', () => {
    expect(findNewestMessageId([event, newest])).toBe(newest.message.id);
    expect(findNewestMessageId([event])).toBeUndefined();
    expect(findNewestMessageId(undefined)).toBeUndefined();
  });
});
