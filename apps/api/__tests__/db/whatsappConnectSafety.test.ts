import { createHash } from 'node:crypto';

import { AuditAction, WorkspaceRole } from '@repo/contracts';
import {
  auditEvents,
  inboxChannelCredentials,
  inboxChannels,
  inboxConnectAttempts,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import { createSyntheticWhatsAppGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import type { WhatsAppConnectGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import { hashConnectTicket } from '../../src/modules/integrations/metaNative/whatsapp/connect/ticket';
import {
  addMember,
  connectTenant,
  createConnectApp,
  createGatedGateway,
  createRecordingCredentialWriter,
  syntheticMetaId,
  ticketFromSetupUrl,
  USER_HEADER,
} from '../utils/whatsappConnectFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const PRIVATE_NO_STORE = 'private, no-store';
const SEEDED_DIGEST = 'synthetic-digest:seeded-before-the-attempt';

describe('WhatsApp connect safety over real Postgres: actor binding, generations and unresolved attempts', () => {
  let test: TestDatabase;
  let fetchSpy: jest.SpyInstance;

  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    (['log', 'info', 'warn', 'error'] as const).forEach((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined)
    );
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  /** Builds one workspace, its app and helpers; `pauseAt` holds one provider step pending until released. */
  async function setup({
    pauseAt,
    claimedRole,
    wrap,
  }: {
    pauseAt?: keyof WhatsAppConnectGateway;
    claimedRole?: WorkspaceRole;
    wrap?: (inner: WhatsAppConnectGateway) => WhatsAppConnectGateway;
  } = {}) {
    const { db } = test;
    const tenant = await connectTenant(db);
    const synthetic = createSyntheticWhatsAppGateway();
    const gated = pauseAt ? createGatedGateway(synthetic.gateway, pauseAt) : undefined;
    const gateway = wrap ? wrap(synthetic.gateway) : (gated?.gateway ?? synthetic.gateway);
    const { writer, writes } = createRecordingCredentialWriter();
    const app = createConnectApp({ db, gateway, credentials: writer, claimedRole });
    const base = `/api/workspaces/${tenant.workspaceId}`;
    const send = (path: string, user: string | null, method: string, body?: unknown) =>
      app.request(base + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { [USER_HEADER]: user } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const start = (body: object = { returnTarget: 'web' }, user: string | null = tenant.userId) =>
      send('/inbox/channels/whatsapp/connect', user, 'POST', body);
    const startTicket = async (body?: object, user?: string | null) => {
      const response = await start(body, user);
      expect(response.status).toBe(201);
      const json = await response.json();
      return { ...json, ticket: ticketFromSetupUrl(json.setupUrl) as string };
    };
    const complete = (
      ticket: string,
      scenario = 'ok',
      ids: { wabaId?: string; phoneNumberId?: string } = {}
    ) =>
      send('/inbox/channels/whatsapp/complete', null, 'POST', {
        ticket,
        code: `synthetic-${scenario}`,
        wabaId: ids.wabaId ?? syntheticMetaId(),
        phoneNumberId: ids.phoneNumberId ?? syntheticMetaId(),
      });
    const read = (attemptId: string, user: string | null = tenant.userId) =>
      send(`/inbox/channels/whatsapp/connect/${attemptId}`, user, 'GET');
    const disconnect = (channelId: string, user: string | null = tenant.userId) =>
      send(`/inbox/channels/whatsapp/${channelId}`, user, 'DELETE');
    const attemptRow = async (attemptId: string) =>
      (
        await db.select().from(inboxConnectAttempts).where(eq(inboxConnectAttempts.id, attemptId))
      )[0]!;
    const channelsOf = () =>
      db.select().from(inboxChannels).where(eq(inboxChannels.workspaceId, tenant.workspaceId));
    const credentialsOf = () =>
      db
        .select()
        .from(inboxChannelCredentials)
        .where(eq(inboxChannelCredentials.workspaceId, tenant.workspaceId));
    /** A connected channel with credentials that exist before the attempt, so a reconnect has something to protect. */
    const seedConnectedChannel = async () => {
      const providerIdentityRef = syntheticMetaId();
      const [channel] = await db
        .insert(inboxChannels)
        .values({
          workspaceId: tenant.workspaceId,
          type: 'whatsapp',
          providerIdentityRef,
          displayName: 'Existing number',
          status: 'connected',
        })
        .returning();
      await db.insert(inboxChannelCredentials).values({
        workspaceId: tenant.workspaceId,
        channelId: channel!.id,
        accessTokenEnc: SEEDED_DIGEST,
        keyId: 'synthetic-test',
      });
      return channel!;
    };
    return {
      ...tenant,
      ...synthetic,
      gated,
      writes,
      base,
      send,
      start,
      startTicket,
      complete,
      read,
      disconnect,
      attemptRow,
      channelsOf,
      credentialsOf,
      seedConnectedChannel,
    };
  }

  /** Runs `complete` and returns once the provider step is pending, leaving the request in flight. */
  async function holdComplete(
    f: Awaited<ReturnType<typeof setup>>,
    ticket: string,
    scenario: string,
    ids: { wabaId?: string; phoneNumberId?: string } = {}
  ) {
    const response = f.complete(ticket, scenario, ids);
    await f.gated!.reached;
    // Wrapped so awaiting this helper does not wait for the held request itself.
    return { response };
  }

  const AUTHORITY_LOSSES = [
    [
      'the member was removed',
      (db: TestDatabase['db'], memberId: string) =>
        db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, memberId)),
    ],
    [
      'the member was rebound to another user',
      async (db: TestDatabase['db'], memberId: string) => {
        const other = await connectTenant(db);
        await db
          .update(workspaceMembers)
          .set({ userId: other.userId })
          .where(eq(workspaceMembers.id, memberId));
      },
    ],
    [
      'the member was demoted',
      (db: TestDatabase['db'], memberId: string) =>
        db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, memberId)),
    ],
    [
      'the workspace stopped being active',
      (db: TestDatabase['db'], _memberId: string, workspaceId: string) =>
        db.update(workspaces).set({ status: 'deleting' }).where(eq(workspaces.id, workspaceId)),
    ],
  ] as const;

  /** Marks an attempt resolved by an authority outside this module; no route does that, so the test stands in for it. */
  async function resolveIndependently(attemptId: string) {
    await test.db
      .update(inboxConnectAttempts)
      .set({ status: 'cancelled', failureReason: 'superseded' })
      .where(eq(inboxConnectAttempts.id, attemptId));
  }

  describe('authority lost while the provider call is in flight', () => {
    describe.each(AUTHORITY_LOSSES)('when %s', (_name, lose) => {
      it('a new connection held at exchangeCode, before anything was subscribed, ends failed forbidden and releases its channel', async () => {
        const f = await setup({ pauseAt: 'exchangeCode' });
        const started = await f.startTicket();
        const held = await holdComplete(f, started.ticket, 'ok');
        await lose(test.db, f.memberId, f.workspaceId);
        f.gated!.release();
        const response = await held.response;
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          status: 'failed',
          failureReason: 'forbidden',
        });
        const row = await f.attemptRow(started.attemptId);
        expect([row.status, row.failureReason]).toEqual(['failed', 'forbidden']);
        expect((await f.channelsOf()).filter((c) => c.status === 'connected')).toEqual([]);
        expect(await f.credentialsOf()).toEqual([]);
      });

      it.each(['subscribeApp', 'readHealth'] as const)(
        'a new connection held at %s, after the app may have been subscribed, stays unknown: nothing is released or claimed absent',
        async (pauseAt) => {
          const f = await setup({ pauseAt });
          const started = await f.startTicket();
          const held = await holdComplete(f, started.ticket, 'ok');
          await lose(test.db, f.memberId, f.workspaceId);
          f.gated!.release();
          const response = await held.response;
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({
            status: 'unknown',
            failureReason: 'provider_unconfirmed',
          });
          const [channel] = await f.channelsOf();
          expect(channel!.status).toBe('connecting');
          const row = await f.attemptRow(started.attemptId);
          expect([row.status, row.resultChannelId]).toEqual(['unknown', channel!.id]);
          // Credentials stay, so an authoritative readback remains possible, and the attempt stays unresolved.
          expect(await f.credentialsOf()).toHaveLength(1);
        }
      );

      it('a reconnect held at readHealth stays unknown and leaves the channel and its credentials exactly as they were', async () => {
        const f = await setup({ pauseAt: 'readHealth' });
        const channel = await f.seedConnectedChannel();
        const started = await f.startTicket({
          returnTarget: 'web',
          reconnectChannelId: channel.id,
        });
        const held = await holdComplete(f, started.ticket, 'ok', {
          phoneNumberId: channel.providerIdentityRef,
        });
        await lose(test.db, f.memberId, f.workspaceId);
        f.gated!.release();
        const response = await held.response;
        expect(await response.json()).toMatchObject({
          status: 'unknown',
          failureReason: 'provider_unconfirmed',
        });
        const [after] = await f.channelsOf();
        expect([after!.status, after!.version]).toEqual([channel.status, channel.version]);
        expect((await f.credentialsOf()).map((c) => c.accessTokenEnc)).toEqual([SEEDED_DIGEST]);
        expect(f.writes).toEqual([]);
        expect((await f.attemptRow(started.attemptId)).status).toBe('unknown');
      });
    });

    it('refuses before any provider call when the starting member lost the permission after the ticket was issued', async () => {
      const f = await setup();
      const started = await f.startTicket();
      await test.db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, f.memberId));
      const response = await f.complete(started.ticket);
      expect(await response.json()).toMatchObject({ status: 'failed', failureReason: 'forbidden' });
      expect(f.calls).toEqual([]);
    });
  });

  describe('a stale in-flight reconnect cannot undo a newer decision', () => {
    it.each([
      ['exchangeCode', 'failed', 'superseded', 'failed'],
      ['readHealth', 'unknown', 'provider_unconfirmed', 'unknown'],
    ] as const)(
      'an explicit disconnect while held at %s wins: nothing is written, and the attempt is %s',
      async (pauseAt, status, reason, attemptStatus) => {
        const f = await setup({ pauseAt });
        const channel = await f.seedConnectedChannel();
        const started = await f.startTicket({
          returnTarget: 'web',
          reconnectChannelId: channel.id,
        });
        const held = await holdComplete(f, started.ticket, 'ok', {
          phoneNumberId: channel.providerIdentityRef,
        });
        const disconnected = await f.disconnect(channel.id);
        expect(disconnected.status).toBe(200);
        // A local disconnect does not cancel the call that is already running.
        expect((await f.attemptRow(started.attemptId)).status).toBe('calling_provider');
        f.gated!.release();
        const response = await held.response;
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ status, failureReason: reason });
        const [after] = await f.channelsOf();
        expect(after!.status).toBe('disconnected');
        expect(await f.credentialsOf()).toEqual([]);
        expect(f.writes).toEqual([]);
        expect((await f.attemptRow(started.attemptId)).status).toBe(attemptStatus);
      }
    );

    it('a disconnect never resolves an attempt that may have reached the provider, and a replacement start stays refused', async () => {
      const f = await setup();
      const channel = await f.seedConnectedChannel();
      const calling = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      await test.db
        .update(inboxConnectAttempts)
        .set({ status: 'calling_provider' })
        .where(eq(inboxConnectAttempts.id, calling.attemptId));
      expect((await f.disconnect(channel.id)).status).toBe(200);
      expect((await f.attemptRow(calling.attemptId)).status).toBe('calling_provider');
      expect((await f.start({ returnTarget: 'web', reconnectChannelId: channel.id })).status).toBe(
        409
      );
    });

    it('a disconnect does cancel a still-open ticket for the channel, since no provider call has started', async () => {
      const f = await setup();
      const channel = await f.seedConnectedChannel();
      const open = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      expect((await f.disconnect(channel.id)).status).toBe(200);
      expect((await f.attemptRow(open.attemptId)).status).toBe('cancelled');
      expect((await f.complete(open.ticket)).status).toBe(409);
      expect(f.calls).toEqual([]);
    });

    it('records who disconnected in the audit log, user and member', async () => {
      const f = await setup();
      const channel = await f.seedConnectedChannel();
      expect((await f.disconnect(channel.id)).status).toBe(200);
      const events = await test.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, f.workspaceId),
            eq(auditEvents.action, AuditAction.CHANNEL_DISCONNECTED)
          )
        );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorUserId: f.userId,
        actorMemberId: f.memberId,
        targetType: 'channel',
        targetId: channel.id,
      });
    });

    it('an older call resolved by an independent authority cannot write over a newer reconnect: 409, no write', async () => {
      const f = await setup({ pauseAt: 'readHealth' });
      const channel = await f.seedConnectedChannel();
      const ids = { phoneNumberId: channel.providerIdentityRef };
      const older = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      const heldOlder = await holdComplete(f, older.ticket, 'ok', ids);

      // While the older attempt may still be talking to the provider, no replacement can start.
      const blocked = await f.start({ returnTarget: 'web', reconnectChannelId: channel.id });
      expect(blocked.status).toBe(409);
      expect((await blocked.json()).error.code).toBe('unknown_outcome');

      await resolveIndependently(older.attemptId);
      const newer = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      const newerResult = await f.complete(newer.ticket, 'ok', ids);
      expect(await newerResult.json()).toMatchObject({ status: 'completed' });
      const [connected] = await f.credentialsOf();
      const newerDigest = connected!.accessTokenEnc;
      expect(newerDigest).not.toBe(SEEDED_DIGEST);
      const versionBefore = (await f.channelsOf())[0]!.version;

      f.gated!.release();
      const response = await heldOlder.response;
      expect(response.status).toBe(409);
      const [after] = await f.channelsOf();
      expect([after!.status, after!.version]).toEqual(['connected', versionBefore]);
      expect((await f.credentialsOf()).map((c) => c.accessTokenEnc)).toEqual([newerDigest]);
      expect(f.writes).toHaveLength(1);
      expect((await f.attemptRow(older.attemptId)).status).toBe('cancelled');
    });

    it('another writer advancing the channel generation leaves the in-flight completion unknown without writing', async () => {
      const f = await setup({ pauseAt: 'readHealth' });
      const channel = await f.seedConnectedChannel();
      const started = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      const held = await holdComplete(f, started.ticket, 'ok', {
        phoneNumberId: channel.providerIdentityRef,
      });
      await test.db
        .update(inboxChannels)
        .set({ version: sql`version+1` })
        .where(eq(inboxChannels.id, channel.id));
      f.gated!.release();
      const response = await held.response;
      expect(await response.json()).toMatchObject({
        status: 'unknown',
        failureReason: 'provider_unconfirmed',
      });
      expect((await f.credentialsOf()).map((c) => c.accessTokenEnc)).toEqual([SEEDED_DIGEST]);
      expect(f.writes).toEqual([]);
      expect((await f.channelsOf())[0]!.status).toBe('connected');
      expect((await f.attemptRow(started.attemptId)).status).toBe('unknown');
    });

    it('a new connection whose attempt was resolved independently mid-flight is never connected: 409', async () => {
      const f = await setup({ pauseAt: 'readHealth' });
      const started = await f.startTicket();
      const held = await holdComplete(f, started.ticket, 'ok');
      expect((await f.channelsOf())[0]!.status).toBe('connecting');
      await resolveIndependently(started.attemptId);
      f.gated!.release();
      const response = await held.response;
      expect(response.status).toBe(409);
      expect((await f.channelsOf()).filter((c) => c.status === 'connected')).toEqual([]);
      expect((await f.attemptRow(started.attemptId)).status).toBe('cancelled');
    });
  });

  describe('failure classification and unresolved attempts', () => {
    it.each([
      ['subscribe_rejected', 'provider_unconfirmed'],
      ['subscribe_timeout', 'provider_timeout'],
      ['health_rejected', 'provider_unconfirmed'],
      ['health_timeout', 'provider_timeout'],
    ] as const)(
      '%s after the provider may have acted is unknown, keeps the channel connecting, and blocks a new attempt',
      async (scenario, reason) => {
        const f = await setup();
        const started = await f.startTicket();
        const response = await f.complete(started.ticket, scenario);
        expect(await response.json()).toMatchObject({ status: 'unknown', failureReason: reason });
        const row = await f.attemptRow(started.attemptId);
        expect([row.status, row.failureReason]).toEqual(['unknown', reason]);
        const [channel] = await f.channelsOf();
        expect(channel!.status).toBe('connecting');
        expect(row.resultChannelId).toBe(channel!.id);

        const blocked = await f.start();
        expect(blocked.status).toBe(409);
        expect((await blocked.json()).error.code).toBe('unknown_outcome');
        // Nothing here resolves it or releases what it created: the credentials stay for an authoritative readback.
        expect(await f.credentialsOf()).toHaveLength(1);
        expect((await f.attemptRow(started.attemptId)).status).toBe('unknown');
        expect((await f.start()).status).toBe(409);
      }
    );

    it('a definitive refusal before anything was subscribed is failed and does not block a new attempt', async () => {
      const f = await setup();
      const started = await f.startTicket();
      const response = await f.complete(started.ticket, 'exchange_rejected');
      expect(await response.json()).toMatchObject({ status: 'failed' });
      expect((await f.start()).status).toBe(201);
    });

    it('an unexpected exception after the app may have been subscribed is unknown, never a definitive failure', async () => {
      const f = await setup({
        wrap: (inner) => ({
          ...inner,
          subscribeApp: async () => {
            throw new Error('boom: not a gateway error');
          },
        }),
      });
      const started = await f.startTicket();
      const response = await f.complete(started.ticket);
      expect(await response.json()).toMatchObject({
        status: 'unknown',
        failureReason: 'provider_unconfirmed',
      });
      const row = await f.attemptRow(started.attemptId);
      expect([row.status, row.failureReason]).toEqual(['unknown', 'provider_unconfirmed']);
      expect((await f.start()).status).toBe(409);
    });

    it('an unexpected exception during the code exchange is unknown as well, never a definitive failure', async () => {
      const f = await setup({
        wrap: (inner) => ({
          ...inner,
          exchangeCode: async () => {
            throw new Error('socket hang up');
          },
        }),
      });
      const started = await f.startTicket();
      const response = await f.complete(started.ticket);
      expect(await response.json()).toMatchObject({ status: 'unknown' });
    });

    it('a crashed calling_provider attempt blocks the workspace, and no member can unblock it through the API', async () => {
      const f = await setup();
      const admin = await addMember(test.db, f.workspaceId, WorkspaceRole.ADMIN);
      const started = await f.startTicket();
      await test.db
        .update(inboxConnectAttempts)
        .set({ status: 'calling_provider' })
        .where(eq(inboxConnectAttempts.id, started.attemptId));

      expect((await f.start()).status).toBe(409);
      expect((await f.start({ returnTarget: 'web' }, admin.userId)).status).toBe(409);
      // There is no human reconcile route: a claim of absence without provider proof is not offered.
      const old = await f.send(
        `/connect-attempts/${started.attemptId}/reconcile`,
        f.userId,
        'POST'
      );
      expect(old.status).toBe(404);
      const unblock = await f.send(
        `/inbox/channels/whatsapp/connect/${started.attemptId}/reconcile`,
        f.userId,
        'POST'
      );
      expect(unblock.status).toBe(404);
      expect((await f.attemptRow(started.attemptId)).status).toBe('calling_provider');
      expect((await f.start()).status).toBe(409);
    });

    it('supersedes an older open ticket of the workspace and leaves other channel types alone', async () => {
      const f = await setup();
      const older = await f.startTicket();
      const [instagram] = await test.db
        .insert(inboxConnectAttempts)
        .values({
          workspaceId: f.workspaceId,
          memberId: f.memberId,
          actorUserId: f.userId,
          channelType: 'instagram',
          ticketHash: hashConnectTicket(`ig${'x'.repeat(41)}`),
          returnTarget: 'web',
          status: 'open',
          expiresAt: sql`now() + interval '10 minutes'`,
        })
        .returning();
      const newer = await f.startTicket();
      const olderRow = await f.attemptRow(older.attemptId);
      expect([olderRow.status, olderRow.failureReason]).toEqual(['cancelled', 'superseded']);
      expect((await f.attemptRow(newer.attemptId)).status).toBe('open');
      expect((await f.attemptRow(instagram!.id)).status).toBe('open');
      expect((await f.complete(older.ticket)).status).toBe(409);
    });

    it('refuses to complete a legacy attempt that has no recorded user and leaves it untouched', async () => {
      const f = await setup();
      const ticket = 'L'.repeat(43);
      const [legacy] = await test.db
        .insert(inboxConnectAttempts)
        .values({
          workspaceId: f.workspaceId,
          memberId: f.memberId,
          channelType: 'whatsapp',
          ticketHash: hashConnectTicket(ticket),
          returnTarget: 'web',
          status: 'open',
          expiresAt: sql`now() + interval '10 minutes'`,
        })
        .returning();
      expect((await f.complete(ticket)).status).toBe(409);
      expect(f.calls).toEqual([]);
      expect((await f.attemptRow(legacy!.id)).status).toBe('open');
    });
  });

  describe('fresh authorization beats claimed permissions', () => {
    it('start, read and disconnect all re-check the database even when the session still claims owner', async () => {
      const f = await setup({ claimedRole: WorkspaceRole.OWNER });
      const channel = await f.seedConnectedChannel();
      const started = await f.startTicket();
      await test.db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, f.memberId));

      expect((await f.start()).status).toBe(403);
      expect((await f.read(started.attemptId)).status).toBe(404);
      expect((await f.disconnect(channel.id)).status).toBe(403);
      expect((await f.channelsOf())[0]!.status).toBe('connected');
      expect(
        await test.db.select().from(auditEvents).where(eq(auditEvents.workspaceId, f.workspaceId))
      ).toEqual([]);
    });

    it('reads an attempt only for the user and member that started it', async () => {
      const f = await setup();
      const admin = await addMember(test.db, f.workspaceId, WorkspaceRole.ADMIN);
      const started = await f.startTicket();
      expect((await f.read(started.attemptId)).status).toBe(200);
      expect((await f.read(started.attemptId, admin.userId)).status).toBe(404);

      const rebindTarget = await connectTenant(test.db);
      await test.db
        .update(workspaceMembers)
        .set({ userId: rebindTarget.userId })
        .where(eq(workspaceMembers.id, f.memberId));
      expect((await f.read(started.attemptId, f.userId)).status).toBe(404);
      // The rebound member can sign in as that user but is not the user the attempt was bound to.
      const [usersRow] = await test.db
        .select()
        .from(users)
        .where(eq(users.id, rebindTarget.userId));
      expect(usersRow).toBeDefined();
      expect((await f.read(started.attemptId, rebindTarget.userId)).status).toBe(404);
    });
  });

  describe('the status read is one locked snapshot', () => {
    it.each([
      ['a removal', { removedAt: new Date() }],
      ['a demotion', { role: WorkspaceRole.AGENT }],
    ] as const)(
      'waits for an uncommitted member change and then reports absent after %s',
      async (_label, change) => {
        const f = await setup();
        const started = await f.startTicket();
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let markUpdated: () => void = () => undefined;
        const updated = new Promise<void>((resolve) => (markUpdated = resolve));
        const changing = test.db.transaction(async (tx) => {
          await tx.update(workspaceMembers).set(change).where(eq(workspaceMembers.id, f.memberId));
          markUpdated();
          await gate;
        });
        await updated;
        // The read has to wait for the row lock instead of answering from the old, authorized state.
        const reading = Promise.resolve(f.read(started.attemptId));
        const early = await Promise.race([
          reading.then(() => 'answered'),
          new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
        ]);
        expect(early).toBe('waiting');
        release();
        await changing;
        const response = await reading;
        expect(response.status).toBe(404);
        expect(JSON.stringify(await response.json())).not.toContain(started.attemptId);
      }
    );

    it('reads a live attempt only through the WhatsApp namespace and for the starting user', async () => {
      const f = await setup();
      const started = await f.startTicket();
      const response = await f.read(started.attemptId);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        attemptId: started.attemptId,
        channelType: 'whatsapp',
        status: 'open',
      });
      // The generic path is not claimed by this adapter.
      const generic = await f.send(`/connect-attempts/${started.attemptId}`, f.userId, 'GET');
      expect(generic.status).toBe(404);
    });
  });

  describe('every response is private and uncacheable', () => {
    it('sets the header on success and on 401, 403, 404, 409 and 422 for each route', async () => {
      const f = await setup();
      const agent = await addMember(test.db, f.workspaceId, WorkspaceRole.AGENT);
      const channel = await f.seedConnectedChannel();
      const started = await f.startTicket();
      const unknownId = '00000000-0000-4000-8000-000000000000';
      const responses = await Promise.all([
        f.start({ returnTarget: 'web' }, null),
        f.start({ returnTarget: 'web' }, agent.userId),
        f.start({ bad: true }),
        f.start({ returnTarget: 'web', reconnectChannelId: unknownId }),
        f.complete('short'),
        f.complete(started.ticket.replace(/./g, 'z')),
        f.send('/inbox/channels/whatsapp/complete', null, 'POST', { ticket: started.ticket }),
        f.read(started.attemptId, null),
        f.read(unknownId),
        f.disconnect(channel.id, null),
        f.disconnect(channel.id, agent.userId),
        f.disconnect(unknownId),
        f.read(started.attemptId),
        f.send('/inbox/channels/whatsapp/connect', f.userId, 'POST', undefined),
      ]);
      const statuses = responses.map((r) => r.status);
      for (const response of responses) {
        expect(response.headers.get('cache-control')).toBe(PRIVATE_NO_STORE);
      }
      expect(statuses).toEqual(expect.arrayContaining([401, 403, 404, 409, 422, 200]));
    });
  });

  it('never stores a plaintext token and still ends connected on the happy path', async () => {
    const f = await setup();
    const started = await f.startTicket();
    const response = await f.complete(started.ticket);
    expect(await response.json()).toMatchObject({ status: 'completed' });
    const [credential] = await f.credentialsOf();
    const token = f.writes[0]!.accessToken;
    expect(credential!.accessTokenEnc).toBe(
      `synthetic-digest:${createHash('sha256').update(token).digest('hex')}`
    );
    expect((await f.channelsOf())[0]!.status).toBe('connected');
    const row = await f.attemptRow(started.attemptId);
    expect(row.actorUserId).toBe(f.userId);
  });
});
