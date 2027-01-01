import { randomUUID } from 'node:crypto';
import { WorkspaceRole, receiptHealthSchema } from '@repo/contracts';
import {
  inboxChannels,
  inboxConversations,
  inboxMessages,
  inboxWebhookEvents as receipts,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';

import { claim, drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { delivery, send } from '../../src/modules/inbox/messages';
import { readReceiptHealth } from '../../src/modules/inbox/readiness';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { overrideTransaction } from '../utils/overrideTransaction';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

const READY = {
  webhookVerifyTokenSet: true,
  appSecretSet: true,
  secretsKeySet: true,
  receiveLoopEnabled: true,
};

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

/** Creates a synthetic tenant, then signs a fixture payload for its actual channel. */
async function tenant(db: Database) {
  const fixture = await inboxTenant(db);
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, fixture.channelId));
  const router = metaWebhook({ db, provider: PROVIDER });
  const post = (value: object, field = 'messages', identity = channel!.providerIdentityRef) =>
    router.request('/whatsapp', signed(envelope(identity, value, field)));
  return { ...fixture, post };
}

/** Reads the exact stored receipt for one fixture channel and provider reference. */
async function receiptFor(db: Database, channelId: string, ref: string) {
  const [row] = await db
    .select()
    .from(receipts)
    .where(and(eq(receipts.channelId, channelId), eq(receipts.providerEventRef, ref)));
  if (!row) throw new Error('Expected synthetic receipt');
  return row;
}

/** Simulates the passage of the lease using just the isolated fixture row. */
async function expire(db: Database, id: string) {
  await db
    .update(receipts)
    .set({ lockedUntil: new Date(0) })
    .where(eq(receipts.id, id));
}

describe('receipt recovery acceptance on disposable Postgres', () => {
  it('keeps identical provider references separate, and scopes a drain to the exact channel', async () => {
    const { db } = test;
    const a = await tenant(db);
    const b = await tenant(db);
    const [second] = await db
      .insert(inboxChannels)
      .values({
        workspaceId: a.workspaceId,
        displayName: 'Synthetic second channel',
        type: 'whatsapp',
        providerIdentityRef: randomUUID(),
        status: 'connected',
        isCoexistence: true,
        connectedAt: new Date(0),
      })
      .returning();
    const value = { messages: [MESSAGE] };
    expect((await a.post(value)).status).toBe(200);
    expect((await a.post(value, 'messages', second!.providerIdentityRef)).status).toBe(200);
    expect((await b.post(value)).status).toBe(200);
    expect((await a.post(value)).status).toBe(200);
    expect(await db.select().from(receipts)).toHaveLength(3);
    const scope = { channelId: second!.id, providerEventRef: MESSAGE.id };
    expect(await drainOne(db, scope)).toBe(true);
    expect(await drainOne(db, scope)).toBe(false);
    expect(await db.select().from(inboxMessages)).toMatchObject([
      { workspaceId: a.workspaceId, channelId: second!.id, providerMessageId: MESSAGE.id },
    ]);
    expect((await receiptFor(db, a.channelId, MESSAGE.id)).status).toBe('pending');
    expect((await receiptFor(db, b.channelId, MESSAGE.id)).status).toBe('pending');
    expect(await drainOne(db, { channelId: a.channelId, providerEventRef: MESSAGE.id })).toBe(true);
    expect(await drainOne(db, { channelId: b.channelId, providerEventRef: MESSAGE.id })).toBe(true);
    expect(await db.select().from(inboxMessages)).toHaveLength(3);
    expect(await drainOne(db)).toBe(false);

    const echoRef = 'duplicate-echo-fixture';
    const echo = { message_echoes: [{ ...MESSAGE, id: echoRef, to: MESSAGE.from }] };
    expect((await a.post(echo, 'smb_message_echoes', second!.providerIdentityRef)).status).toBe(
      200
    );
    expect((await a.post(echo, 'smb_message_echoes', second!.providerIdentityRef)).status).toBe(
      200
    );
    const echoScope = { channelId: second!.id, providerEventRef: echoRef };
    expect(await drainOne(db, echoScope)).toBe(true);
    expect(await drainOne(db, echoScope)).toBe(false);
    expect(
      await db.select().from(inboxMessages).where(eq(inboxMessages.origin, 'native_echo'))
    ).toMatchObject([
      { workspaceId: a.workspaceId, channelId: second!.id, providerMessageId: echoRef },
    ]);
    expect(await db.select().from(inboxMessages)).toHaveLength(4);
  });

  it('never applies a WhatsApp receipt to an Instagram channel or claims an Instagram-only receipt', async () => {
    const { db } = test;
    const t = await tenant(db);
    const [instagram] = await db
      .insert(inboxChannels)
      .values({
        workspaceId: t.workspaceId,
        displayName: 'Synthetic Instagram channel',
        type: 'instagram',
        providerIdentityRef: randomUUID(),
        status: 'connected',
        connectedAt: new Date(0),
      })
      .returning();
    const payload = {
      type: 'inbound_message',
      identityRef: MESSAGE.from,
      aliases: [],
      parts: [{ kind: 'text', content: 'Synthetic source mismatch' }],
    };
    const [mismatch, deferred] = await db
      .insert(receipts)
      .values([
        {
          workspaceId: t.workspaceId,
          channelId: instagram!.id,
          source: 'whatsapp',
          eventType: 'inbound_message',
          providerEventRef: 'mismatched-source',
          idempotencyKey: randomUUID(),
          payloadRedacted: payload,
        },
        {
          workspaceId: t.workspaceId,
          channelId: instagram!.id,
          source: 'instagram',
          eventType: 'inbound_message',
          providerEventRef: 'instagram-held-for-future-drain',
          idempotencyKey: randomUUID(),
          payloadRedacted: payload,
        },
      ])
      .returning();
    expect(await drainOne(db)).toBe(true);
    expect(await receiptFor(db, instagram!.id, mismatch!.providerEventRef)).toMatchObject({
      status: 'failed',
      lastErrorCode: 'invalid_receipt',
    });
    expect(
      await drainOne(db, {
        channelId: instagram!.id,
        providerEventRef: deferred!.providerEventRef,
      })
    ).toBe(false);
    expect(await receiptFor(db, instagram!.id, deferred!.providerEventRef)).toEqual(deferred);
    expect(await db.select().from(inboxMessages)).toHaveLength(0);
  });

  it('keeps an unresolved identity separate when a later valid identity arrives', async () => {
    const { db } = test;
    const t = await tenant(db);
    const [held] = await db
      .insert(receipts)
      .values({
        workspaceId: t.workspaceId,
        channelId: t.channelId,
        source: 'whatsapp',
        eventType: 'inbound_message',
        providerEventRef: 'held-identity-event',
        idempotencyKey: randomUUID(),
        payloadRedacted: {
          type: 'inbound_message',
          aliases: [],
          parts: [{ kind: 'text', content: 'Synthetic held identity' }],
        },
      })
      .returning();
    expect(await drainOne(db)).toBe(true);
    expect(await receiptFor(db, t.channelId, held!.providerEventRef)).toMatchObject({
      status: 'failed',
      lastErrorCode: 'identity_held',
    });
    expect(await db.select().from(inboxMessages)).toHaveLength(0);

    // A separate valid event may be projected; an unresolved identity is not guessed from its content.
    const value = { messages: [{ ...MESSAGE, id: 'valid-identity-event' }] };
    expect((await t.post(value)).status).toBe(200);
    expect(
      await drainOne(db, { channelId: t.channelId, providerEventRef: 'valid-identity-event' })
    ).toBe(true);
    expect(await db.select().from(inboxMessages)).toMatchObject([
      { providerMessageId: 'valid-identity-event' },
    ]);
    const heldScope = { channelId: t.channelId, providerEventRef: held!.providerEventRef };
    for (let attempt = 2; attempt <= 6; attempt += 1) {
      await db
        .update(receipts)
        .set({ nextAttemptAt: new Date(0) })
        .where(eq(receipts.id, held!.id));
      expect(await drainOne(db, heldScope)).toBe(true);
    }
    expect(await receiptFor(db, t.channelId, held!.providerEventRef)).toMatchObject({
      status: 'dead',
      attempts: 6,
      lastErrorCode: 'identity_held',
    });
    expect(await db.select().from(inboxMessages)).toHaveLength(1);
  });

  it('reclaims a status lease between claim and apply, leaving the replacement and delivery untouched by the old worker', async () => {
    const { db } = test;
    const t = await tenant(db);
    await t.post({ messages: [MESSAGE] });
    await drainOne(db);
    const [conversation] = await db.select().from(inboxConversations);
    const outgoing = await send(t.workspaceId, db, {
      conversationId: conversation!.id,
      ...actingAs(t.memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      isPrivate: false,
      content: 'Synthetic draft',
    });
    const ref = 'status-reclaim-fixture';
    await delivery(t.workspaceId, db, outgoing.id, 'sent', ref);
    await t.post({ statuses: [{ id: ref, status: 'read' }] });
    const row = await receiptFor(db, t.channelId, ref);
    const scope = { channelId: t.channelId, providerEventRef: ref };
    let transaction = 0;
    // The first transaction commits the original claim. Before the second (apply) begins,
    // force an expired lease and let a different worker claim it through the real repository.
    const interrupted = overrideTransaction(db, async (run, config) => {
      transaction += 1;
      if (transaction === 2) {
        await expire(db, row.id);
        expect(await claim(db, scope)).toMatchObject({ id: row.id, attempts: 2 });
      }
      return db.transaction(run, config);
    });
    expect(await drainOne(interrupted, scope)).toBe(true);
    expect(transaction).toBe(2);
    expect(await receiptFor(db, t.channelId, ref)).toMatchObject({
      status: 'processing',
      attempts: 2,
      lastErrorCode: null,
    });
    expect(
      await db.select().from(inboxMessages).where(eq(inboxMessages.id, outgoing.id))
    ).toMatchObject([{ deliveryStatus: 'sent' }]);
    expect(await drainOne(db, scope)).toBe(false);
    await expire(db, row.id);
    expect(await drainOne(db, scope)).toBe(true);
    expect(await receiptFor(db, t.channelId, ref)).toMatchObject({
      status: 'done',
      attempts: 3,
      payloadRedacted: null,
      lockedUntil: null,
    });
    expect(
      await db.select().from(inboxMessages).where(eq(inboxMessages.id, outgoing.id))
    ).toMatchObject([{ deliveryStatus: 'read' }]);
    expect((await t.post({ statuses: [{ id: ref, status: 'read' }] })).status).toBe(200);
    expect(await drainOne(db, scope)).toBe(false);
  });

  it('counts each abandoned claim, parks an exhausted lease without projecting content, and reports only redacted health', async () => {
    const { db } = test;
    const t = await tenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, t.memberId));
    const ref = 'crash-budget-canary';
    await t.post({ messages: [{ ...MESSAGE, id: ref }] });
    const row = await receiptFor(db, t.channelId, ref);
    const scope = { channelId: t.channelId, providerEventRef: ref };
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      expect(await claim(db, scope)).toMatchObject({
        id: row.id,
        attempts: attempt,
        status: 'processing',
      });
      expect(await drainOne(db, scope)).toBe(false);
      await expire(db, row.id);
    }
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(await drainOne(db, scope)).toBe(true);
      expect(warn.mock.calls).toEqual([['inbox.webhook.dead', { errorCode: 'lease_expired' }]]);
    } finally {
      warn.mockRestore();
    }
    expect(await receiptFor(db, t.channelId, ref)).toMatchObject({
      status: 'dead',
      attempts: 7,
      lastErrorCode: 'lease_expired',
      lockedUntil: null,
    });
    expect(await db.select().from(inboxMessages)).toHaveLength(0);
    expect(await drainOne(db, scope)).toBe(false);
    const health = await readReceiptHealth(
      db,
      { workspaceId: t.workspaceId, memberId: t.memberId, userId: t.userId },
      READY
    );
    expect(receiptHealthSchema.safeParse(health).success).toBe(true);
    expect(health.receipts.byStatus).toMatchObject({ dead: 1, done: 0 });
    expect(health.receipts.deadByError.lease_expired).toBe(1);
    expect(health.providerVerification).toBe('unverified');
    expect(JSON.stringify(health)).not.toContain(ref);
    expect(JSON.stringify(health)).not.toContain(MESSAGE.from);
    expect(JSON.stringify(health)).not.toContain(MESSAGE.text.body);
  });
});
