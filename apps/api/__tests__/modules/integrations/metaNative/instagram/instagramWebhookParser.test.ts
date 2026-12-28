import { EVENT } from '../../../../../src/modules/inbox/provider/providerEvents';
import { parseInstagram } from '../../../../../src/modules/integrations/metaNative/instagram/instagramWebhookParser';

const ACCOUNT = '17841400000000001';
const CUSTOMER = '123456789012345';
const OTHER_ACCOUNT = '17841400000000002';
const TIMESTAMP = 1798423200000;

// Each fixture is synthetic and intentionally contains no live account or customer data.
function incoming(message: Record<string, unknown>) {
  return {
    sender: { id: CUSTOMER },
    recipient: { id: ACCOUNT },
    timestamp: TIMESTAMP,
    message,
  };
}

// Wrap messaging events for the chosen Instagram account.
function envelope(messaging: unknown[], id = ACCOUNT) {
  return { object: 'instagram', entry: [{ id, messaging }] };
}

// Make the expected provider event shape explicit and checked by the shared receipt schema.
function event(content: string, type = 'inbound_message', route = ACCOUNT, ref = 'm_test') {
  return {
    route,
    ref,
    payload: {
      type,
      identityRef: CUSTOMER,
      timestamp: TIMESTAMP,
      aliases: [],
      parts: [{ kind: 'text', content }],
    },
  };
}

describe('parseInstagram', () => {
  it('normalizes inbound text and preserves whitespace and millisecond timestamps', () => {
    const result = parseInstagram(envelope([incoming({ mid: 'm_test', text: ' Hi 👋 ' })]));
    expect(result).toEqual({ events: [event(' Hi 👋 ')], ignored: [] });
    expect(EVENT.parse(result.events[0])).toEqual(result.events[0]);
  });

  it('takes direction and identity from account participation, preserving outbound echo IDs', () => {
    const echo = {
      ...incoming({ mid: 'm_test', text: 'Reply', is_echo: true }),
      sender: { id: ACCOUNT },
      recipient: { id: CUSTOMER },
    };
    const result = parseInstagram(
      envelope([echo, { ...echo, message: { mid: 'm_2', text: 'Reply 2' } }])
    );
    expect(result.events).toEqual([
      event('Reply', 'echo_message'),
      event('Reply 2', 'echo_message', ACCOUNT, 'm_2'),
    ]);
    expect(result.ignored).toEqual([]);
  });

  it('keeps equal customer and message ids separated by account routes', () => {
    const result = parseInstagram({
      object: 'instagram',
      entry: [
        { id: ACCOUNT, messaging: [incoming({ mid: 'm_test', text: 'A' })] },
        {
          id: OTHER_ACCOUNT,
          messaging: [
            { ...incoming({ mid: 'm_test', text: 'B' }), recipient: { id: OTHER_ACCOUNT } },
          ],
        },
      ],
    });
    expect(result.events).toEqual([event('A'), event('B', 'inbound_message', OTHER_ACCOUNT)]);
  });

  it('preserves redelivery identity for a downstream channel-scoped dedupe', () => {
    const input = envelope([incoming({ mid: 'm_test', text: 'Same' })]);
    expect(parseInstagram(input)).toEqual(parseInstagram(input));
  });

  it('maps customer postbacks using the stable mid and visible title only', () => {
    const result = parseInstagram(
      envelope([
        {
          sender: { id: CUSTOMER },
          recipient: { id: ACCOUNT },
          timestamp: TIMESTAMP,
          postback: { mid: 'm_test', title: 'View products', payload: 'INTERNAL_ACTION' },
        },
      ])
    );
    expect(result).toEqual({ events: [event('View products')], ignored: [] });
  });

  it('ignores outgoing postbacks and never treats them as user activity', () => {
    const result = parseInstagram(
      envelope([
        {
          sender: { id: ACCOUNT },
          recipient: { id: CUSTOMER },
          timestamp: TIMESTAMP,
          postback: { mid: 'm_test', title: 'Internal', payload: 'ACTION' },
        },
      ])
    );
    expect(result).toEqual({ events: [], ignored: ['unsupported_postback'] });
  });

  it('does not create timeline events for unverified reads, unsend, media, handoff, or historical messages', () => {
    const result = parseInstagram(
      envelope([
        { read: { mid: 'm_test' } },
        incoming({ mid: 'deleted', text: 'old', is_deleted: true }),
        incoming({
          mid: 'attachment',
          text: 'caption',
          attachments: [{ payload: { url: 'https://example.invalid' } }],
        }),
        incoming({ mid: 'handoff', text: 'handoff', handoff_reason: 'other' }),
        incoming({ mid: 'replay', text: 'old', is_replay: true }),
        incoming({ mid: 'self', text: 'old', is_self_reply: true }),
        incoming({ mid: 'blank' }),
        { reaction: { mid: 'other' } },
        { message_edit: { mid: 'other' } },
      ])
    );
    expect(result).toEqual({
      events: [],
      ignored: [
        'unverified_read',
        'unverified_unsend',
        'unsupported_media',
        'unsupported_message',
        'replayed_or_self_reply',
        'replayed_or_self_reply',
        'unsupported_message',
        'unsupported_event',
        'unsupported_event',
      ],
    });
  });

  it('ignores unrelated change notifications without inspecting content', () => {
    expect(
      parseInstagram({
        object: 'instagram',
        entry: [{ id: ACCOUNT, changes: [{ field: 'comments' }] }],
      })
    ).toEqual({
      events: [],
      ignored: ['unsupported_change'],
    });
  });

  it('rejects ambiguous sender/recipient routing and conflicting echo markers', () => {
    expect(() =>
      parseInstagram(envelope([incoming({ mid: 'm', text: 'wrong' })], OTHER_ACCOUNT))
    ).toThrow('routing');
    expect(() =>
      parseInstagram(envelope([incoming({ mid: 'm', text: 'wrong', is_echo: true })]))
    ).toThrow('routing');
    expect(() =>
      parseInstagram(
        envelope([{ ...incoming({ mid: 'm', text: 'wrong' }), sender: { id: ACCOUNT } }])
      )
    ).toThrow('routing');
    expect(() =>
      parseInstagram(envelope([{ ...incoming({ mid: 'm', text: 'wrong' }), read: { mid: 'm' } }]))
    ).toThrow('Ambiguous');
  });

  it.each([
    { object: 'page', entry: [] },
    { object: 'instagram', entry: [{ id: 'other-invalid', messaging: [] }] },
    { object: 'instagram', entry: [{ id: ACCOUNT }] },
    envelope([
      {
        ...incoming({ mid: 'm', text: 'valid' }),
        message: { mid: 'x'.repeat(513), text: 'valid' },
      },
    ]),
    envelope([
      {
        sender: { id: CUSTOMER },
        recipient: { id: ACCOUNT },
        timestamp: TIMESTAMP,
        postback: { title: 'Option', payload: 'ACTION' },
      },
    ]),
    envelope([incoming({ text: 'missing mid' })]),
    envelope([incoming({ mid: 'm', text: 'x'.repeat(8193) })]),
    envelope([incoming({ mid: 'm', text: 'blank\0' })]),
    envelope([incoming({ mid: 'm', text: '   ' })]),
    envelope([incoming({ mid: 'm', text: 'valid', is_deleted: 'true' })]),
    envelope([{ ...incoming({ mid: 'm', text: 'valid' }), timestamp: 1798423200 }]),
    envelope([{ ...incoming({ mid: 'm', text: 'valid' }), timestamp: TIMESTAMP + 0.5 }]),
    envelope([{ ...incoming({ mid: 'm', text: 'valid' }), sender: { id: 123456 } }]),
    envelope([incoming({ mid: 'm', attachments: Array(17).fill({}) })]),
  ])('rejects malformed known forms: %#', (input) => {
    expect(() => parseInstagram(input)).toThrow();
  });

  it('rejects oversized entries and aggregate batches rather than yielding partial results', () => {
    expect(() =>
      parseInstagram({ object: 'instagram', entry: Array(33).fill({ id: ACCOUNT, messaging: [] }) })
    ).toThrow();
    const message = incoming({ mid: 'm', text: 'Hi' });
    expect(() => parseInstagram(envelope(Array(257).fill(message)))).toThrow();
    expect(() =>
      parseInstagram({
        object: 'instagram',
        entry: [
          { id: ACCOUNT, messaging: Array(129).fill(message) },
          { id: ACCOUNT, messaging: Array(128).fill(message) },
        ],
      })
    ).toThrow('batch exceeds');
  });

  it('rejects a malformed item even after a valid item', () => {
    expect(() =>
      parseInstagram(
        envelope([incoming({ mid: 'm', text: 'Hi' }), incoming({ mid: 'm2', text: null })])
      )
    ).toThrow();
  });
});
