import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { parseWhatsapp } from '../../src/modules/integrations/metaNative/whatsapp/whatsappWebhookParser';
import { createFakeDatabase } from '../utils/fakeDatabase';
import { envelope, signed, MESSAGE, PROVIDER, FAKE } from '../utils/webhookFixtures';

it('authenticates exact bytes, bounds requests and fails closed without logging payloads', async () => {
  const { db } = createFakeDatabase([]);
  const router = metaWebhook({ provider: PROVIDER, db, maxBytes: 512 });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const query = '?hub.mode=subscribe&hub.verify_token=fixture&hub.challenge=abc';
    expect(await (await router.request('/whatsapp' + query)).text()).toBe('abc');
    expect((await router.request('/instagram' + query.replace('fixture', 'bad'))).status).toBe(403);
    expect((await router.request('/instagram' + query.replace('subscribe', 'bad'))).status).toBe(
      403
    );
    const post = signed('{"canary":1}');
    expect((await router.request('/whatsapp', { method: 'POST', body: 'canary' })).status).toBe(
      401
    );
    expect((await router.request('/whatsapp', { ...post, body: '{"canary":2}' })).status).toBe(401);
    expect((await router.request('/whatsapp', signed('canary'))).status).toBe(400);
    expect((await router.request('/whatsapp', signed('é'.repeat(257)))).status).toBe(413);
    expect(
      (
        await router.request(
          '/instagram',
          signed('{"object":"instagram","entry":[{"messaging":[{}]}]}')
        )
      ).status
    ).toBe(503);
    expect(
      (await router.request('/whatsapp', signed(envelope('id', { messages: [MESSAGE] })))).status
    ).toBe(503);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/canary|fixture|sha256|webhooks/);
    expect((await metaWebhook({ db, provider: FAKE }).request('/whatsapp', post)).status).toBe(200);
  } finally {
    warn.mockRestore();
  }
});
it('walks all entries and changes, strips extraneous data and preserves part order', () => {
  const messages = [
    'text',
    'image',
    'audio',
    'document',
    'video',
    'sticker',
    'button',
    'interactive',
    'location',
    'contacts',
    'order',
    'reaction',
    'ephemeral',
    'request_welcome',
  ].map((type) => ({
    ...MESSAGE,
    type,
    button: { text: 'A' },
    interactive: { list_reply: { title: 'B' } },
    contacts: [{}, {}],
  }));
  const { entry } = JSON.parse(
    envelope('route', {
      messages,
      statuses: [{ id: 'out', status: 'failed', errors: [{ code: 100, title: 'canary' }] }],
    })
  );
  const batch = { changes: [...entry[0].changes, ...entry[0].changes] };
  const events = parseWhatsapp({ entry: [batch, batch] });
  expect(events).toHaveLength(48);
  expect(
    events
      .slice(0, 11)
      .map(({ payload }) => payload.type !== 'message_status' && payload.parts[0]?.kind)
  ).toEqual([
    'text',
    'media',
    'media',
    'media',
    'media',
    'media',
    'text',
    'text',
    'location',
    'contact_card',
    'unsupported',
  ]);
  expect(events[11]?.payload).toMatchObject({ error: 'provider_100' });
  expect(JSON.stringify(events)).not.toContain('canary');
});
