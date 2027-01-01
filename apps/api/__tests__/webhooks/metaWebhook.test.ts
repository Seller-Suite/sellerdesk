import { metaNative } from '../../src/modules/integrations/metaNative/metaWebhookVerifier';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { parseWhatsapp } from '../../src/modules/integrations/metaNative/whatsapp/whatsappWebhookParser';
import { argsOf, createFakeDatabase } from '../utils/fakeDatabase';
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

it('allows only matched aliases and normalizes echo recipients and timestamps', () => {
  const value = {
    contacts: [
      { wa_id: '123', user_id: 'unrelated' },
      { wa_id: '456', user_id: 'same', parent_user_id: 'parent' },
    ],
    message_echoes: [
      {
        ...MESSAGE,
        to: '456',
        to_user_id: 'same',
        timestamp: '1700000000',
        type: 'interactive',
        interactive: { button_reply: { title: 'Yes' } },
      },
    ],
  };
  const events = parseWhatsapp(JSON.parse(envelope('id', value, 'smb_message_echoes')));
  expect(events).toEqual([
    {
      route: 'id',
      ref: MESSAGE.id,
      payload: {
        type: 'echo_message',
        identityRef: '456',
        timestamp: 1700000000000,
        aliases: [
          { aliasKind: 'bsuid', aliasRef: 'same' },
          { aliasKind: 'parent_bsuid', aliasRef: 'parent' },
        ],
        parts: [{ kind: 'text', content: 'Yes' }],
      },
    },
  ]);
});

it('keeps only usable changes, redacts unsafe error codes and leaves missing identities unresolved', () => {
  const value = {
    messages: [
      { ...MESSAGE, errors: [{ title: 'canary' }] },
      { id: 'alias', type: 'text', from_parent_user_id: 'parent', text: { body: 'Hello' } },
    ],
    statuses: [
      { id: 'x', status: 'future' },
      { id: 'y', status: 'read' },
      { id: 'z', status: 'failed', errors: [{ code: -1, title: 'canary' }] },
    ],
  };
  expect(parseWhatsapp(JSON.parse(envelope('id', value, 'history')))).toEqual([]);
  const events = parseWhatsapp(JSON.parse(envelope('id', value)));
  expect(events).toHaveLength(3);
  expect(events[0]?.payload).toMatchObject({
    identityRef: undefined,
    aliases: [{ aliasKind: 'parent_bsuid', aliasRef: 'parent' }],
  });
  expect(events[1]?.payload).toEqual({ type: 'message_status', status: 'read' });
  expect(events[2]?.payload).toEqual({
    type: 'message_status',
    status: 'failed',
    error: 'provider_rejected',
  });
  expect(JSON.stringify(events)).not.toContain('canary');
});

it('rejects missing configuration and declared oversize bodies without hitting persistence', async () => {
  const { db, calls } = createFakeDatabase([]);
  const provider = metaNative({ META_APP_SECRET: ' ', META_WEBHOOK_VERIFY_TOKEN: ' ' });
  const post = signed('{}');
  expect(provider.verifyChallenge('subscribe', ' ')).toBe(false);
  expect((await metaWebhook().request('/whatsapp', post)).status).toBe(401);
  expect((await metaWebhook({ db, provider }).request('/whatsapp', post)).status).toBe(401);
  const app = metaWebhook({ db, provider: PROVIDER, maxBytes: 16 });
  expect(
    (
      await app.request('/whatsapp', {
        ...post,
        headers: { ...post.headers, 'content-length': '17' },
      })
    ).status
  ).toBe(413);
  for (const body of ['null', '42', '{}', '{"object":"x"}'])
    expect((await app.request('/whatsapp', signed(body))).status).toBe(200);
  expect(calls).toHaveLength(0);
});

it('routes only active registry entries and distinguishes status transitions in the dedupe key', async () => {
  const channel = { id: 'c', workspaceId: 'w', route: 'active', status: 'connected' };
  const { db, calls } = createFakeDatabase([
    [channel, { ...channel, route: 'off', status: 'disconnected' }],
    [],
  ]);
  const entry = ['unknown', 'off', 'active'].flatMap(
    (route) =>
      JSON.parse(
        envelope(route, {
          workspaceId: 'untrusted',
          messages: [MESSAGE],
          statuses: ['sent', 'read'].map((status) => ({ id: 'out', status })),
        })
      ).entry
  );
  const app = metaWebhook({ db, provider: PROVIDER });
  const result = await app.request(
    '/whatsapp',
    signed(JSON.stringify({ object: 'whatsapp_business_account', entry }))
  );
  expect(result.status).toBe(200);
  const rows = argsOf(calls, 'values')[0]?.[0] as { idempotencyKey: string }[];
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map((row) => row.idempotencyKey)).size).toBe(3);
  for (const row of rows) expect(row).toMatchObject({ channelId: 'c', workspaceId: 'w' });
  expect(JSON.stringify(rows)).not.toMatch(/untrusted|canary/);
});

it('counts only newly committed receipts, never duplicates or a failed batch', async () => {
  const route = 'canary-channel';
  const channel = {
    id: 'canary-channel-id',
    workspaceId: 'canary-workspace',
    route,
    status: 'connected',
  };
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const { db, calls } = createFakeDatabase([
      [channel],
      [{ id: 'canary-inserted' }],
      [channel],
      [],
      [channel],
      new Error('canary-exception'),
    ]);
    const router = metaWebhook({ provider: PROVIDER, db });
    const post = signed(envelope(route, { messages: [MESSAGE, MESSAGE] }));
    expect((await router.request('/whatsapp', post)).status).toBe(200);
    expect((await router.request('/whatsapp', post)).status).toBe(200);
    expect((await router.request('/whatsapp', post)).status).toBe(503);
    expect(info.mock.calls).toEqual([['inbox.webhook.received', { count: 1 }]]);
    expect(argsOf(calls, 'returning')).toHaveLength(3);
    expect(warn.mock.calls).toEqual([['inbox.webhook.rejected', { reason: 'persist_failed' }]]);
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toMatch(/canary|fixture|sha256/);
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
});

it('emits no received count if a later insert batch rolls back the POST', async () => {
  const route = 'synthetic-batch-route';
  const { db, calls } = createFakeDatabase([
    [{ id: 'c', workspaceId: 'w', route, status: 'connected' }],
    Array.from({ length: 500 }, () => ({ id: 'synthetic' })),
    new Error('sensitive-canary'),
  ]);
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const messages = Array.from({ length: 501 }, (_, index) => ({ ...MESSAGE, id: String(index) }));
    const app = metaWebhook({ db, provider: PROVIDER });
    expect((await app.request('/whatsapp', signed(envelope(route, { messages })))).status).toBe(
      503
    );
    expect(argsOf(calls, 'returning')).toHaveLength(2);
    expect(info).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['inbox.webhook.rejected', { reason: 'persist_failed' }]]);
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
});
