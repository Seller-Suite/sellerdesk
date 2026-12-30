import { createHash } from 'node:crypto';

import { EVENT } from '../../../../../src/modules/inbox/provider/providerEvents';
import { verifyAndMapInstagramReceipts } from '../../../../../src/modules/integrations/metaNative/instagram/instagramReceiptMapper';
import {
  IG_ACCOUNT,
  IG_CHANNEL,
  IG_CUSTOMER,
  IG_OTHER_ACCOUNT,
  IG_SECRET,
  IG_WORKSPACE,
  channelRoute,
  echo,
  envelope,
  incoming,
  signRaw,
  signedBytes,
} from '../../../../utils/instagramFixtures';

// Sign and map a body against the given channel rows with the synthetic secret.
const run = (body: unknown, channels = [channelRoute()], over = {}) =>
  verifyAndMapInstagramReceipts({
    ...signedBytes(body),
    secret: IG_SECRET,
    channels,
    ...over,
  });
// Recompute the expected channel-scoped idempotency key independently of the mapper.
const keyFor = (ref: string, type: string) =>
  createHash('sha256')
    .update(JSON.stringify(['instagram', IG_CHANNEL, ref, type, null]))
    .digest('hex');

describe('verifyAndMapInstagramReceipts', () => {
  it('maps inbound text to a tenant-keyed row that the drain schema accepts', () => {
    const result = run(envelope([incoming({ mid: 'm_1', text: 'Hi' })]));
    expect(result).toMatchObject({ ok: true, plan: { dropped: [], ignored: [] } });
    if (!result.ok) throw new Error('unreachable');
    expect(result.plan.rows).toEqual([
      {
        workspaceId: IG_WORKSPACE,
        channelId: IG_CHANNEL,
        source: 'instagram',
        providerEventRef: 'm_1',
        eventType: 'inbound_message',
        payloadRedacted: expect.objectContaining({ identityRef: IG_CUSTOMER }),
        idempotencyKey: keyFor('m_1', 'inbound_message'),
      },
    ]);
    expect(
      EVENT.safeParse({
        route: IG_ACCOUNT,
        ref: 'm_1',
        payload: result.plan.rows[0]!.payloadRedacted,
      }).success
    ).toBe(true);
  });

  it('maps echoes and postback titles', () => {
    const postback = {
      sender: { id: IG_CUSTOMER },
      recipient: { id: IG_ACCOUNT },
      timestamp: 1798423200000,
      postback: { mid: 'm_pb', title: 'Order status', payload: 'opaque' },
    };
    const result = run(envelope([echo('m_echo', 'Sent'), postback]));
    if (!result.ok) throw new Error('unreachable');
    expect(result.plan.rows.map((r) => [r.providerEventRef, r.eventType])).toEqual([
      ['m_echo', 'echo_message'],
      ['m_pb', 'inbound_message'],
    ]);
    expect(JSON.stringify(result.plan.rows)).not.toContain('opaque');
  });

  it('keeps redelivered events to one row and separates equal refs across event types', () => {
    const same = incoming({ mid: 'm_1', text: 'Hi' });
    const result = run(envelope([same, same, echo('m_1', 'Hi')]));
    if (!result.ok) throw new Error('unreachable');
    expect(result.plan.rows.map((r) => r.idempotencyKey)).toEqual([
      keyFor('m_1', 'inbound_message'),
      keyFor('m_1', 'echo_message'),
    ]);
  });

  it('drops unknown accounts and disconnected channels without writing a row', () => {
    const result = run(
      {
        object: 'instagram',
        entry: [
          { id: IG_ACCOUNT, messaging: [incoming({ mid: 'm_1', text: 'A' })] },
          {
            id: IG_OTHER_ACCOUNT,
            messaging: [
              { ...incoming({ mid: 'm_2', text: 'B' }), recipient: { id: IG_OTHER_ACCOUNT } },
            ],
          },
        ],
      },
      [channelRoute({ status: 'disconnected' })]
    );
    expect(result).toEqual({
      ok: true,
      plan: { rows: [], dropped: ['channel_disconnected', 'unknown_channel'], ignored: [] },
    });
  });

  it('keeps receiving while reauthorization is required and ignores WhatsApp-typed routes', () => {
    const body = envelope([incoming({ mid: 'm_1', text: 'A' })]);
    expect(run(body, [channelRoute({ status: 'reauthorization_required' })])).toMatchObject({
      ok: true,
      plan: { rows: [expect.anything()] },
    });
    expect(run(body, [channelRoute({ type: 'whatsapp' })])).toMatchObject({
      ok: true,
      plan: { rows: [], dropped: ['unknown_channel'] },
    });
  });

  it('reports ignored unsupported shapes without creating rows', () => {
    const result = run(envelope([incoming({ mid: 'm_1', attachments: [{}] })]));
    expect(result).toEqual({
      ok: true,
      plan: { rows: [], dropped: [], ignored: ['unsupported_media'] },
    });
  });

  it('fails closed on a missing, wrong, malformed or unconfigured signature', () => {
    const body = envelope([incoming({ mid: 'm_1', text: 'A' })]);
    const good = signedBytes(body);
    const attempts = [
      { signature: undefined },
      { signature: 'sha256=' + '0'.repeat(64) },
      { signature: 'sha1=abc' },
      { secret: undefined },
      { secret: '   ' },
      { raw: new TextEncoder().encode(JSON.stringify(body) + ' ') },
      { ...signedBytes(body, 'another-secret') },
    ];
    for (const over of attempts)
      expect(
        verifyAndMapInstagramReceipts({
          ...good,
          secret: IG_SECRET,
          channels: [channelRoute()],
          ...over,
        })
      ).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects signed bodies that are not valid UTF-8 JSON, not Instagram, or malformed', () => {
    // Map a correctly signed arbitrary byte body.
    const call = (raw: Uint8Array) =>
      verifyAndMapInstagramReceipts({
        ...signRaw(raw),
        secret: IG_SECRET,
        channels: [channelRoute()],
      });
    expect(call(new Uint8Array([0xff, 0xfe]))).toEqual({ ok: false, reason: 'invalid_json' });
    expect(call(new TextEncoder().encode('{'))).toEqual({ ok: false, reason: 'invalid_json' });
    expect(call(new TextEncoder().encode('null'))).toEqual({
      ok: false,
      reason: 'unsupported_event',
    });
    expect(run({ object: 'whatsapp_business_account', entry: [] })).toEqual({
      ok: false,
      reason: 'unsupported_event',
    });
    expect(run({ object: 'instagram', entry: [{ id: 'x' }] })).toEqual({
      ok: false,
      reason: 'invalid_json',
    });
  });
});
