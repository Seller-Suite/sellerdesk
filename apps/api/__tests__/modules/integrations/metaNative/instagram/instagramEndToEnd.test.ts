import { instagramSendMessage } from '../../../../../src/modules/integrations/metaNative/instagram/instagramSendMessage';
import {
  planInstagramChannelConnect,
  nextInstagramChannelState,
} from '../../../../../src/modules/integrations/metaNative/instagram/instagramConnect';
import { verifyAndMapInstagramReceipts } from '../../../../../src/modules/integrations/metaNative/instagram/instagramReceiptMapper';
import {
  IG_ACCOUNT,
  IG_CHANNEL,
  IG_CUSTOMER,
  IG_SECRET,
  IG_TOKEN,
  IG_WORKSPACE,
  channelRoute,
  echo,
  envelope,
  incoming,
  signedBytes,
} from '../../../../utils/instagramFixtures';

describe('synthetic Instagram connect, receive and reply', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('external API call attempted');
    });
  });
  afterEach(() => fetchSpy.mockRestore());

  it('connects, receives a signed message, replies inside the window and reconciles the echo', async () => {
    const now = new Date('2026-12-30T10:00:00.000Z');

    // Connect: a fresh attempt for the same member yields a connected channel plan.
    const connect = planInstagramChannelConnect({
      attempt: {
        id: 'a1',
        workspaceId: IG_WORKSPACE,
        memberId: 'm1',
        createdAt: new Date(now.getTime() - 1000),
        usedAt: null,
      },
      claim: { workspaceId: IG_WORKSPACE, memberId: 'm1' },
      now,
      account: { id: IG_ACCOUNT, handle: 'synthetic.shop' },
      existing: null,
    });
    if (!connect.ok) throw new Error('connect failed');
    const channel = channelRoute({
      providerIdentityRef: connect.channel.providerIdentityRef,
      status: connect.channel.status,
    });

    // Receive: the signed customer message is routed to the connected channel.
    const received = verifyAndMapInstagramReceipts({
      ...signedBytes(envelope([incoming({ mid: 'm_in', text: 'Is this in stock?' })])),
      secret: IG_SECRET,
      channels: [channel],
    });
    if (!received.ok) throw new Error('receive failed');
    expect(received.plan.rows).toHaveLength(1);
    const [inbound] = received.plan.rows;
    expect(inbound).toMatchObject({ channelId: IG_CHANNEL, eventType: 'inbound_message' });
    const customerTime = new Date((inbound!.payloadRedacted as { timestamp: number }).timestamp);

    // Reply: inside the window the prepared request goes to the injected transport only.
    const transport = jest.fn().mockResolvedValue({ status: 200, body: { message_id: 'm_out' } });
    const reply = await instagramSendMessage(transport)({
      accountId: IG_ACCOUNT,
      recipientId: IG_CUSTOMER,
      token: IG_TOKEN,
      graphApiVersion: 'v23.0',
      content: 'Yes, two left',
      lastIncomingAt: customerTime,
      now: new Date(customerTime.getTime() + 60_000),
    });
    expect(reply).toEqual({ ok: true, providerMessageId: 'm_out' });

    // Echo: the account-originated copy carries the same provider id, so it reconciles to the send.
    const echoed = verifyAndMapInstagramReceipts({
      ...signedBytes(envelope([echo('m_out', 'Yes, two left')])),
      secret: IG_SECRET,
      channels: [channel],
    });
    if (!echoed.ok) throw new Error('echo failed');
    expect(echoed.plan.rows[0]).toMatchObject({
      providerEventRef: 'm_out',
      eventType: 'echo_message',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('blocks the reply once the window closes and surfaces reauthorization on an auth failure', async () => {
    const lastIncomingAt = new Date('2026-12-30T10:00:00.000Z');
    const transport = jest.fn().mockResolvedValue({ status: 400, body: { error: { code: 190 } } });
    const send = instagramSendMessage(transport);
    const base = {
      accountId: IG_ACCOUNT,
      recipientId: IG_CUSTOMER,
      token: IG_TOKEN,
      graphApiVersion: 'v23.0',
      content: 'Hello',
      lastIncomingAt,
    };
    await expect(
      send({ ...base, now: new Date(lastIncomingAt.getTime() + 25 * 3_600_000) })
    ).resolves.toMatchObject({ code: 'window_expired' });
    expect(transport).not.toHaveBeenCalled();

    const failed = await send({ ...base, now: new Date(lastIncomingAt.getTime() + 60_000) });
    expect(failed).toEqual({ ok: false, code: 'channel_disconnected', outcome: 'not_accepted' });
    expect(nextInstagramChannelState('connected', 'auth_error')).toBe('reauthorization_required');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
