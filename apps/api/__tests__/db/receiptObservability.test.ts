import { eq } from 'drizzle-orm';
import { inboxChannels, inboxWebhookEvents as receipts } from '@repo/database';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
});

it('counts one durable receipt across concurrent redelivery, one fenced completion and one terminal poison', async () => {
  const { db } = test;
  const tenant = await inboxTenant(db);
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, tenant.channelId));
  const router = metaWebhook({ db, provider: PROVIDER });
  const canary = 'redact-me@example.test private-token-123456789';
  const value = { messages: [{ ...MESSAGE, text: { body: canary } }] };
  const post = (body: object) =>
    router.request('/whatsapp', signed(envelope(channel!.providerIdentityRef, body)));
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const requests = await Promise.all([post(value), post(value)]);
    expect(requests.map((response) => response.status)).toEqual([200, 200]);
    expect(await db.select().from(receipts)).toHaveLength(1);
    expect((await Promise.all([drainOne(db), drainOne(db)])).sort()).toEqual([false, true]);
    expect((await post(value)).status).toBe(200);
    expect(await drainOne(db)).toBe(false);
    expect(info.mock.calls).toEqual([
      ['inbox.webhook.received', { count: 1 }],
      ['inbox.drain.processed'],
      ['inbox.webhook.lag_ms', { value: expect.any(Number) }],
    ]);
    const metric = info.mock.calls[2]?.[1] as { value: number };
    expect(Number.isFinite(metric.value) && metric.value >= 0).toBe(true);

    expect((await post({ messages: [{ ...MESSAGE, id: 'poison' }] })).status).toBe(200);
    await db
      .update(receipts)
      .set({ payloadRedacted: {}, attempts: 5 })
      .where(eq(receipts.status, 'pending'));
    expect(await drainOne(db)).toBe(true);
    expect(await drainOne(db)).toBe(false);
    expect(await db.select().from(receipts).where(eq(receipts.status, 'dead'))).toHaveLength(1);
    expect(info.mock.calls.slice(3)).toEqual([['inbox.webhook.received', { count: 1 }]]);
    expect(warn.mock.calls).toEqual([['inbox.webhook.dead', { errorCode: 'invalid_receipt' }]]);
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toContain(canary);
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toContain(tenant.workspaceId);
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toContain(
      channel!.providerIdentityRef
    );
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
});
