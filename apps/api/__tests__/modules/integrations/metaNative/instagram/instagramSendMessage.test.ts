import {
  instagramSendMessage,
  prepareInstagramTextRequest,
} from '../../../../../src/modules/integrations/metaNative/instagram/instagramSendMessage';
import type { InstagramSendInput } from '../../../../../src/modules/integrations/metaNative/instagram/types';
import { IG_ACCOUNT, IG_CUSTOMER, IG_TOKEN } from '../../../../utils/instagramFixtures';

const NOW = new Date('2026-12-30T10:00:00.000Z');
const input: InstagramSendInput = {
  accountId: IG_ACCOUNT,
  recipientId: IG_CUSTOMER,
  token: IG_TOKEN,
  graphApiVersion: 'v23.0',
  content: 'Your order is packed',
  lastIncomingAt: new Date(NOW.getTime() - 3_600_000),
  now: NOW,
};
// Run the sender over a mocked transport with optional input overrides.
const send = (transport: jest.Mock, over: Partial<InstagramSendInput> = {}) =>
  instagramSendMessage(transport)({ ...input, ...over });

describe('prepareInstagramTextRequest', () => {
  it('builds the text request with the token only in the Authorization header', () => {
    const request = prepareInstagramTextRequest(input)!;
    expect(request.url).toBe(`https://graph.instagram.com/v23.0/${IG_ACCOUNT}/messages`);
    expect(request.headers).toEqual({
      authorization: `Bearer ${IG_TOKEN}`,
      'content-type': 'application/json',
    });
    expect(JSON.parse(request.body)).toEqual({
      recipient: { id: IG_CUSTOMER },
      message: { text: 'Your order is packed' },
    });
    expect(request.url + request.body).not.toContain(IG_TOKEN);
  });

  it('rejects every field that could alter the URL, header or body', () => {
    const bad: Partial<InstagramSendInput>[] = [
      { accountId: '1/../2' },
      { accountId: '' },
      { recipientId: 'abc' },
      { recipientId: '1'.repeat(33) },
      { graphApiVersion: 'latest' },
      { token: '  ' },
      { token: 'a\r\nX-Injected: 1' },
      { content: '   ' },
      { content: 'a\0b' },
      { content: 'x'.repeat(10_001) },
    ];
    for (const over of bad) expect(prepareInstagramTextRequest({ ...input, ...over })).toBeNull();
  });
});

describe('instagramSendMessage', () => {
  it('returns the provider message id for an accepted text', async () => {
    const transport = jest.fn().mockResolvedValue({ status: 200, body: { message_id: 'm_out' } });
    await expect(send(transport)).resolves.toEqual({ ok: true, providerMessageId: 'm_out' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('refuses an expired or unknown window before any call', async () => {
    const transport = jest.fn();
    for (const lastIncomingAt of [new Date(NOW.getTime() - 86_400_000), null]) {
      await expect(send(transport, { lastIncomingAt })).resolves.toEqual({
        ok: false,
        code: 'window_expired',
        outcome: 'not_accepted',
      });
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses invalid input before any call', async () => {
    const transport = jest.fn();
    await expect(send(transport, { content: ' ' })).resolves.toEqual({
      ok: false,
      code: 'validation_failed',
      outcome: 'not_accepted',
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    [429, undefined, 'rate_limited'],
    [400, 4, 'rate_limited'],
    [400, 613, 'rate_limited'],
    [401, undefined, 'channel_disconnected'],
    [400, 190, 'channel_disconnected'],
    [400, 100, 'provider_rejected'],
    [403, undefined, 'provider_rejected'],
  ])('treats HTTP %s / code %s as a definitive %s', async (status, code, expected) => {
    const transport = jest.fn().mockResolvedValue({ status, body: { error: { code } } });
    await expect(send(transport)).resolves.toEqual({
      ok: false,
      code: expected,
      outcome: 'not_accepted',
    });
  });

  it.each([
    ['a 5xx', () => Promise.resolve({ status: 503, body: {} })],
    ['a 408', () => Promise.resolve({ status: 408, body: {} })],
    ['a timeout or transport error', () => Promise.reject(new Error('SYNTHETIC_secret'))],
    ['an accepted reply without an id', () => Promise.resolve({ status: 200, body: {} })],
    [
      'an accepted reply with a blank id',
      () => Promise.resolve({ status: 200, body: { message_id: '' } }),
    ],
    ['an unreadable failure body', () => Promise.resolve({ status: 500, body: 'oops' })],
  ])('reports %s as an unknown outcome that is never retryable', async (_name, respond) => {
    const result = await send(jest.fn().mockImplementation(respond));
    expect(result).toEqual({ ok: false, code: 'unknown_outcome', outcome: 'unknown' });
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC_secret');
  });
});
