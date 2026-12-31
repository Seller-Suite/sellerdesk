import { createHash } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxConnectAttempts,
  workspaceMembers,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createSyntheticWhatsAppGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import {
  addMember,
  connectTenant,
  createConnectApp,
  createRecordingCredentialWriter,
  insertDisconnectedChannel,
  syntheticMetaId,
  ticketFromSetupUrl,
  USER_HEADER,
} from '../utils/whatsappConnectFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('WhatsApp connect over real Postgres with a synthetic provider', () => {
  let test: TestDatabase;
  let fetchSpy: jest.SpyInstance;
  let logSpies: jest.SpyInstance[];

  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    logSpies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined)
    );
  });
  afterEach(() => {
    // The synthetic provider must never reach a network.
    expect(fetchSpy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  // Fails when any secret appears in anything the process logged.
  function expectNothingLogged(...secrets: string[]) {
    const logged = JSON.stringify(logSpies.flatMap((spy) => spy.mock.calls));
    for (const secret of secrets) expect(logged).not.toContain(secret);
  }

  async function fixture(role: WorkspaceRole = WorkspaceRole.OWNER) {
    const { db } = test;
    const tenant = await connectTenant(db, role);
    const { gateway, calls } = createSyntheticWhatsAppGateway();
    const { writer, writes } = createRecordingCredentialWriter();
    const app = createConnectApp({ db, gateway, credentials: writer });
    const base = `/api/workspaces/${tenant.workspaceId}`;
    const send = (
      path: string,
      user: string | null,
      method: string,
      body?: unknown,
      workspaceBase = base
    ) =>
      app.request(workspaceBase + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { [USER_HEADER]: user } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const start = (body: object = { returnTarget: 'web' }, user: string | null = tenant.userId) =>
      send('/inbox/channels/whatsapp/connect', user, 'POST', body);
    const complete = (
      ticket: string,
      scenario = 'ok',
      ids: { wabaId?: string; phoneNumberId?: string } = {},
      workspaceBase = base
    ) =>
      send(
        '/inbox/channels/whatsapp/complete',
        null,
        'POST',
        {
          ticket,
          code: `synthetic-${scenario}`,
          wabaId: ids.wabaId ?? syntheticMetaId(),
          phoneNumberId: ids.phoneNumberId ?? syntheticMetaId(),
        },
        workspaceBase
      );
    const startTicket = async (body?: object, user?: string | null) => {
      const response = await start(body, user);
      expect(response.status).toBe(201);
      const json = await response.json();
      return { ...json, ticket: ticketFromSetupUrl(json.setupUrl) as string };
    };
    const attemptRow = async (attemptId: string) =>
      (
        await test.db
          .select()
          .from(inboxConnectAttempts)
          .where(eq(inboxConnectAttempts.id, attemptId))
      )[0]!;
    const channelsOf = (workspaceId = tenant.workspaceId) =>
      test.db.select().from(inboxChannels).where(eq(inboxChannels.workspaceId, workspaceId));
    const attemptsOf = (workspaceId = tenant.workspaceId) =>
      test.db
        .select()
        .from(inboxConnectAttempts)
        .where(eq(inboxConnectAttempts.workspaceId, workspaceId));
    const credentialsOf = (workspaceId = tenant.workspaceId) =>
      test.db
        .select()
        .from(inboxChannelCredentials)
        .where(eq(inboxChannelCredentials.workspaceId, workspaceId));
    const readStatus = (attemptId: string, user: string | null = tenant.userId) =>
      send(`/inbox/channels/whatsapp/connect/${attemptId}`, user, 'GET');
    return {
      ...tenant,
      app,
      base,
      calls,
      writes,
      send,
      start,
      complete,
      startTicket,
      attemptRow,
      channelsOf,
      attemptsOf,
      credentialsOf,
      readStatus,
    };
  }

  describe('start', () => {
    it('creates a hash-only attempt with a 60 minute expiry and the ticket only in the URL fragment', async () => {
      const f = await fixture();
      const response = await f.start();
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const json = await response.json();
      const url = new URL(json.setupUrl);
      expect(url.protocol).toBe('https:');
      expect(url.pathname).toBe('/connect/whatsapp');
      expect(url.search).toBe('');
      const ticket = ticketFromSetupUrl(json.setupUrl);
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(new URLSearchParams(url.hash.slice(1)).get('workspaceId')).toBe(f.workspaceId);
      const row = await f.attemptRow(json.attemptId);
      expect(row).toMatchObject({
        workspaceId: f.workspaceId,
        memberId: f.memberId,
        channelType: 'whatsapp',
        status: 'open',
        returnTarget: 'web',
        consumedAt: null,
        resultChannelId: null,
        ticketHash: createHash('sha256').update(ticket).digest('hex'),
      });
      expect(JSON.stringify(row)).not.toContain(ticket);
      const rows = (await test.db.execute(
        sql`select extract(epoch from (expires_at - created_at))/60 as minutes from inbox_connect_attempts where id = ${json.attemptId}`
      )) as unknown as { minutes: string }[];
      const minutes = rows[0]!.minutes;
      expect(Number(minutes)).toBeCloseTo(60, 0);
      expect(json.expiresAt).toBe(row.expiresAt.toISOString());
      expectNothingLogged(ticket);
    });

    it('creates a different ticket every time', async () => {
      const f = await fixture();
      const first = await f.startTicket();
      const second = await f.startTicket();
      expect(first.ticket).not.toBe(second.ticket);
      expect(first.attemptId).not.toBe(second.attemptId);
    });

    it('requires a session, workspace membership and the channels.manage permission', async () => {
      const f = await fixture();
      const agent = await addMember(test.db, f.workspaceId, WorkspaceRole.AGENT);
      const outsider = await connectTenant(test.db);
      expect((await f.start({ returnTarget: 'web' }, null)).status).toBe(401);
      const forbidden = await f.start({ returnTarget: 'web' }, agent.userId);
      expect(forbidden.status).toBe(403);
      const notMember = await f.start({ returnTarget: 'web' }, outsider.userId);
      expect(notMember.status).toBe(404);
      expect((await notMember.json()).error.code).toBe('workspace_not_found');
      expect(await f.attemptsOf()).toHaveLength(0);
    });

    it.each([
      { body: {} },
      { body: { returnTarget: 'desktop' } },
      { body: { returnTarget: 'web', importHistory: true } },
      { body: { returnTarget: 'web', reconnectChannelId: 'not-a-uuid' } },
    ])('refuses invalid input $body with 422 and writes nothing', async ({ body }) => {
      const f = await fixture();
      const response = await f.start(body);
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe('validation_failed');
      expect(await f.attemptsOf()).toHaveLength(0);
    });

    it('rejects a reconnect to a channel that is unknown or belongs to another workspace', async () => {
      const f = await fixture();
      const other = await connectTenant(test.db);
      const foreign = await insertDisconnectedChannel(
        test.db,
        other.workspaceId,
        syntheticMetaId()
      );
      for (const reconnectChannelId of [crypto.randomUUID(), foreign.id]) {
        const response = await f.start({ returnTarget: 'web', reconnectChannelId });
        expect(response.status).toBe(404);
        expect((await response.json()).error.code).toBe('channel_not_found');
      }
    });
  });

  describe('complete', () => {
    it('connects only after subscription read-back and health pass, then reports completed', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const ids = { wabaId: syntheticMetaId(), phoneNumberId: syntheticMetaId() };
      const response = await f.complete(started.ticket, 'ok', ids);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const json = await response.json();
      expect(json).toEqual({
        attemptId: started.attemptId,
        status: 'completed',
        failureReason: null,
        returnUrl: `https://app.sellerdesk.example/connect/return?attemptId=${started.attemptId}&workspaceId=${f.workspaceId}`,
      });
      const [channel] = await f.channelsOf();
      expect(channel).toMatchObject({
        type: 'whatsapp',
        providerIdentityRef: ids.phoneNumberId,
        wabaId: ids.wabaId,
        status: 'connected',
        statusReason: null,
        isCoexistence: true,
        qualityRating: 'GREEN',
      });
      expect(channel!.connectedAt).not.toBeNull();
      expect(channel!.lastHealthAt).not.toBeNull();
      const attempt = await f.attemptRow(started.attemptId);
      expect(attempt).toMatchObject({
        status: 'completed',
        failureReason: null,
        resultChannelId: channel!.id,
      });
      expect(attempt.consumedAt).not.toBeNull();
      expect(f.calls.map((call) => call.step)).toEqual([
        'exchangeCode',
        'discoverNumber',
        'subscribeApp',
        'readSubscriptions',
        'readHealth',
      ]);
      expect(f.writes).toHaveLength(1);
      const [credential] = await f.credentialsOf();
      expect(credential).toMatchObject({ workspaceId: f.workspaceId, channelId: channel!.id });
      const token = f.writes[0]!.accessToken;
      const everything = JSON.stringify([json, attempt, channel, credential]);
      expect(everything).not.toContain(token);
      expect(everything).not.toContain(started.ticket);
      expect(everything).not.toContain('synthetic-ok');
      expectNothingLogged(started.ticket, token, 'synthetic-ok');
    });

    it('does not need the Coexistence echo subscription for a standard number', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const response = await f.complete(started.ticket, 'ok_standard');
      expect((await response.json()).status).toBe('completed');
      expect((await f.channelsOf())[0]).toMatchObject({
        status: 'connected',
        isCoexistence: false,
      });
    });

    it('builds a native return link for an attempt started from the app', async () => {
      const f = await fixture();
      const started = await f.startTicket({ returnTarget: 'native' });
      const json = await (await f.complete(started.ticket)).json();
      expect(json.returnUrl).toBe(
        `sellerdesk-test://connect/return?attemptId=${started.attemptId}&workspaceId=${f.workspaceId}`
      );
    });

    it('rejects a replayed ticket with 409 and calls the provider only once', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      expect((await f.complete(started.ticket)).status).toBe(200);
      const replay = await f.complete(started.ticket);
      expect(replay.status).toBe(409);
      expect((await replay.json()).error.code).toBe('connect_attempt_invalid');
      expect(f.calls.filter((call) => call.step === 'exchangeCode')).toHaveLength(1);
      expect(await f.channelsOf()).toHaveLength(1);
    });

    it('lets exactly one of two concurrent completions consume the ticket', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const ids = { wabaId: syntheticMetaId(), phoneNumberId: syntheticMetaId() };
      const responses = await Promise.all([
        f.complete(started.ticket, 'ok', ids),
        f.complete(started.ticket, 'ok', ids),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(f.calls.filter((call) => call.step === 'exchangeCode')).toHaveLength(1);
      expect(await f.channelsOf()).toHaveLength(1);
      expect(f.writes).toHaveLength(1);
    });

    it('rejects an expired ticket with 409, makes no provider call and reads back as expired', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      await test.db
        .update(inboxConnectAttempts)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(inboxConnectAttempts.id, started.attemptId));
      const response = await f.complete(started.ticket);
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('connect_attempt_invalid');
      expect(f.calls).toHaveLength(0);
      expect((await f.attemptRow(started.attemptId)).status).toBe('open');
      const read = await (await f.readStatus(started.attemptId)).json();
      expect(read.status).toBe('expired');
      expect(await f.channelsOf()).toHaveLength(0);
    });

    it('accepts a ticket right up to its expiry', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      await test.db
        .update(inboxConnectAttempts)
        .set({ expiresAt: sql`now() + interval '30 seconds'` })
        .where(eq(inboxConnectAttempts.id, started.attemptId));
      expect((await f.complete(started.ticket)).status).toBe(200);
    });

    it("rejects another workspace's ticket without consuming it", async () => {
      const f = await fixture();
      const other = await connectTenant(test.db);
      const started = await f.startTicket();
      const crossed = await f.complete(
        started.ticket,
        'ok',
        {},
        `/api/workspaces/${other.workspaceId}`
      );
      expect(crossed.status).toBe(409);
      expect((await crossed.json()).error.code).toBe('connect_attempt_invalid');
      expect(f.calls).toHaveLength(0);
      expect((await f.attemptRow(started.attemptId)).status).toBe('open');
      expect(await f.channelsOf(other.workspaceId)).toHaveLength(0);
      expect((await f.complete(started.ticket)).status).toBe(200);
    });

    it('treats a malformed workspace id, unknown ticket or wrong-type ticket as invalid, not as a validation error', async () => {
      const f = await fixture();
      const bogus = await f.complete('A'.repeat(43));
      expect(bogus.status).toBe(409);
      const badWorkspace = await f.complete('A'.repeat(43), 'ok', {}, '/api/workspaces/not-a-uuid');
      expect(badWorkspace.status).toBe(409);
      const shortTicket = await f.complete('short');
      expect(shortTicket.status).toBe(409);
      // An Instagram state is never a WhatsApp ticket.
      const ticket = 'B'.repeat(43);
      await test.db.insert(inboxConnectAttempts).values({
        workspaceId: f.workspaceId,
        memberId: f.memberId,
        channelType: 'instagram',
        ticketHash: createHash('sha256').update(ticket).digest('hex'),
        returnTarget: 'web',
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect((await f.complete(ticket)).status).toBe(409);
      expect(f.calls).toHaveLength(0);
    });

    it('answers a wellformed ticket with bad other fields with 422 and keeps the ticket usable', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const bad = await f.send('/inbox/channels/whatsapp/complete', null, 'POST', {
        ticket: started.ticket,
        code: '',
        wabaId: 'abc',
        phoneNumberId: syntheticMetaId(),
      });
      expect(bad.status).toBe(422);
      expect((await f.attemptRow(started.attemptId)).status).toBe('open');
      const malformed = await f.app.request(`${f.base}/inbox/channels/whatsapp/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });
      expect(malformed.status).toBe(400);
    });

    it.each([
      ['exchange_rejected', 'failed', 'provider_rejected'],
      ['exchange_timeout', 'unknown', 'provider_timeout'],
      ['number_missing', 'failed', 'provider_rejected'],
      ['unlisted_scenario', 'failed', 'provider_rejected'],
    ])(
      '%s before a channel exists ends %s and creates nothing',
      async (scenario, status, reason) => {
        const f = await fixture();
        const started = await f.startTicket();
        const json = await (await f.complete(started.ticket, scenario)).json();
        expect(json).toMatchObject({ status, failureReason: reason });
        expect(await f.channelsOf()).toHaveLength(0);
        expect(f.writes).toHaveLength(0);
        expect(await f.attemptRow(started.attemptId)).toMatchObject({
          status,
          failureReason: reason,
          resultChannelId: null,
        });
        // A used ticket is never replayed after any outcome.
        expect((await f.complete(started.ticket)).status).toBe(409);
      }
    );

    it.each([
      ['subscription_missing', 'error', 'subscription_missing'],
      ['quality_risk', 'error', 'quality_risk'],
      ['status_risk', 'error', 'status_risk'],
    ])(
      '%s leaves the new channel %s with a safe reason, never connected, and the attempt unknown',
      async (scenario, status, reason) => {
        const f = await fixture();
        const started = await f.startTicket();
        const json = await (await f.complete(started.ticket, scenario)).json();
        // The app was already subscribed, so a not-ready reading cannot prove nothing changed at the provider.
        expect(json).toMatchObject({ status: 'unknown', failureReason: 'not_ready' });
        const [channel] = await f.channelsOf();
        expect(channel).toMatchObject({ status, statusReason: reason, connectedAt: null });
        expect(await f.attemptRow(started.attemptId)).toMatchObject({
          status: 'unknown',
          failureReason: 'not_ready',
          resultChannelId: channel!.id,
        });
        expect((await f.start()).status).toBe(409);
      }
    );

    it('keeps the channel connecting and the attempt unknown when the health read times out', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const json = await (await f.complete(started.ticket, 'health_timeout')).json();
      expect(json).toMatchObject({ status: 'unknown', failureReason: 'provider_timeout' });
      const [channel] = await f.channelsOf();
      expect(channel).toMatchObject({ status: 'connecting', statusReason: 'provider_timeout' });
      expect(channel!.connectedAt).toBeNull();
      const read = await (await f.readStatus(started.attemptId)).json();
      expect(read.status).toBe('unknown');
    });

    it('refuses a number already connected in another workspace without naming it', async () => {
      const f = await fixture();
      const other = await connectTenant(test.db);
      const identity = syntheticMetaId();
      const otherStart = await (
        await f.send(
          '/inbox/channels/whatsapp/connect',
          other.userId,
          'POST',
          { returnTarget: 'web' },
          `/api/workspaces/${other.workspaceId}`
        )
      ).json();
      const claimed = await f.complete(
        ticketFromSetupUrl(otherStart.setupUrl),
        'ok',
        { phoneNumberId: identity },
        `/api/workspaces/${other.workspaceId}`
      );
      expect((await claimed.json()).status).toBe('completed');
      const started = await f.startTicket();
      const response = await f.complete(started.ticket, 'ok', { phoneNumberId: identity });
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({
        status: 'failed',
        failureReason: 'provider_rejected',
      });
      expect(text).not.toContain(other.workspaceId);
      expect(await f.channelsOf()).toHaveLength(0);
      expect(await f.channelsOf(other.workspaceId)).toHaveLength(1);
    });

    it('fails with forbidden when the starting member was removed or demoted before completion', async () => {
      const f = await fixture();
      const admin = await addMember(test.db, f.workspaceId, WorkspaceRole.ADMIN);
      for (const change of [{ removedAt: new Date() }, { role: WorkspaceRole.AGENT }]) {
        const started = await f.startTicket({ returnTarget: 'web' }, admin.userId);
        await test.db
          .update(workspaceMembers)
          .set(change)
          .where(eq(workspaceMembers.id, admin.memberId));
        const json = await (await f.complete(started.ticket)).json();
        expect(json).toMatchObject({ status: 'failed', failureReason: 'forbidden' });
        await test.db
          .update(workspaceMembers)
          .set({ removedAt: null, role: WorkspaceRole.ADMIN })
          .where(eq(workspaceMembers.id, admin.memberId));
      }
      expect(f.calls).toHaveLength(0);
      expect(await f.channelsOf()).toHaveLength(0);
    });
  });

  describe('reconnect and disconnect', () => {
    it('moves a channel connected to disconnected and back with the same channel row', async () => {
      const f = await fixture();
      const first = await f.startTicket();
      const ids = { wabaId: syntheticMetaId(), phoneNumberId: syntheticMetaId() };
      await f.complete(first.ticket, 'ok', ids);
      const [channel] = await f.channelsOf();

      const disconnected = await f.send(
        `/inbox/channels/whatsapp/${channel!.id}`,
        f.userId,
        'DELETE'
      );
      expect(disconnected.status).toBe(200);
      expect(await disconnected.json()).toEqual({ channelId: channel!.id, status: 'disconnected' });
      const afterDisconnect = (await f.channelsOf())[0]!;
      expect(afterDisconnect.status).toBe('disconnected');
      expect(await f.credentialsOf()).toHaveLength(0);

      // The identity stays reserved, so a fresh connect cannot take it over; reconnect is the way back.
      const fresh = await f.startTicket();
      const refused = await (await f.complete(fresh.ticket, 'ok', ids)).json();
      expect(refused).toMatchObject({ status: 'failed', failureReason: 'provider_rejected' });

      const again = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel!.id });
      const json = await (await f.complete(again.ticket, 'ok', ids)).json();
      expect(json.status).toBe('completed');
      const channels = await f.channelsOf();
      expect(channels).toHaveLength(1);
      expect(channels[0]).toMatchObject({ id: channel!.id, status: 'connected' });
      expect(channels[0]!.version).toBeGreaterThan(afterDisconnect.version);
      const attempt = await f.attemptRow(again.attemptId);
      expect(attempt).toMatchObject({
        resultChannelId: channel!.id,
        reconnectChannelId: channel!.id,
      });
      expect(await f.credentialsOf()).toHaveLength(1);
    });

    it('fails a reconnect to a different number as wrong_account and changes nothing', async () => {
      const f = await fixture();
      const channel = await insertDisconnectedChannel(test.db, f.workspaceId, syntheticMetaId());
      const started = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      const json = await (await f.complete(started.ticket)).json();
      expect(json).toMatchObject({ status: 'failed', failureReason: 'wrong_account' });
      expect((await f.channelsOf())[0]).toMatchObject({ id: channel.id, status: 'disconnected' });
      expect(await f.channelsOf()).toHaveLength(1);
      expect(f.writes).toHaveLength(0);
      expect(await f.credentialsOf()).toHaveLength(0);
    });

    it('does not degrade a channel when a reconnect is not ready', async () => {
      const f = await fixture();
      const identity = syntheticMetaId();
      const channel = await insertDisconnectedChannel(test.db, f.workspaceId, identity);
      const started = await f.startTicket({ returnTarget: 'web', reconnectChannelId: channel.id });
      const json = await (
        await f.complete(started.ticket, 'quality_risk', { phoneNumberId: identity })
      ).json();
      expect(json).toMatchObject({ status: 'unknown', failureReason: 'not_ready' });
      expect((await f.channelsOf())[0]).toMatchObject({
        status: 'disconnected',
        connectedAt: null,
      });
      expect(f.writes).toHaveLength(0);
      expect((await f.attemptRow(started.attemptId)).status).toBe('unknown');
    });

    it('leaves an Instagram channel alone: disconnecting it through this adapter is a 404', async () => {
      const f = await fixture();
      const [instagram] = await test.db
        .insert(inboxChannels)
        .values({
          workspaceId: f.workspaceId,
          type: 'instagram',
          providerIdentityRef: syntheticMetaId(),
          displayName: 'Shop on Instagram',
          status: 'connected',
        })
        .returning();
      await test.db.insert(inboxChannelCredentials).values({
        workspaceId: f.workspaceId,
        channelId: instagram!.id,
        accessTokenEnc: 'synthetic-digest:instagram',
        keyId: 'synthetic-test',
      });
      const response = await f.send(
        `/inbox/channels/whatsapp/${instagram!.id}`,
        f.userId,
        'DELETE'
      );
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('channel_not_found');
      expect((await f.channelsOf())[0]).toMatchObject({ id: instagram!.id, status: 'connected' });
      expect(await f.credentialsOf()).toHaveLength(1);
    });

    it('requires channels.manage and workspace scope to disconnect', async () => {
      const f = await fixture();
      const agent = await addMember(test.db, f.workspaceId, WorkspaceRole.AGENT);
      const outsider = await connectTenant(test.db);
      const started = await f.startTicket();
      await f.complete(started.ticket);
      const [channel] = await f.channelsOf();
      expect((await f.send(`/inbox/channels/whatsapp/${channel!.id}`, null, 'DELETE')).status).toBe(
        401
      );
      expect(
        (await f.send(`/inbox/channels/whatsapp/${channel!.id}`, agent.userId, 'DELETE')).status
      ).toBe(403);
      const foreign = await f.send(
        `/inbox/channels/whatsapp/${channel!.id}`,
        outsider.userId,
        'DELETE'
      );
      expect(foreign.status).toBe(404);
      // Presenting a channel of another workspace through one's own workspace path finds nothing.
      const crossed = await f.send(
        `/inbox/channels/whatsapp/${channel!.id}`,
        outsider.userId,
        'DELETE',
        undefined,
        `/api/workspaces/${outsider.workspaceId}`
      );
      expect(crossed.status).toBe(404);
      expect((await crossed.json()).error.code).toBe('channel_not_found');
      expect((await f.send('/inbox/channels/whatsapp/not-a-uuid', f.userId, 'DELETE')).status).toBe(
        404
      );
      expect((await f.channelsOf())[0]!.status).toBe('connected');
      expect(await f.credentialsOf()).toHaveLength(1);
    });
  });

  describe('status read', () => {
    it('shows the starting member the attempt moving from open to completed', async () => {
      const f = await fixture();
      const started = await f.startTicket();
      const open = await (await f.readStatus(started.attemptId)).json();
      expect(open).toEqual({
        attemptId: started.attemptId,
        channelType: 'whatsapp',
        status: 'open',
        failureReason: null,
        resultChannelId: null,
        expiresAt: started.expiresAt,
      });
      await f.complete(started.ticket);
      const done = await (await f.readStatus(started.attemptId)).json();
      expect(done.status).toBe('completed');
      expect(done.resultChannelId).toBe((await f.channelsOf())[0]!.id);
    });

    it('answers not_found to another member, a non-member and an attempt of another workspace', async () => {
      const f = await fixture();
      const colleague = await addMember(test.db, f.workspaceId, WorkspaceRole.ADMIN);
      const outsider = await connectTenant(test.db);
      const started = await f.startTicket();

      const other = await f.readStatus(started.attemptId, colleague.userId);
      expect(other.status).toBe(404);
      expect((await other.json()).error.code).toBe('not_found');

      const notMember = await f.readStatus(started.attemptId, outsider.userId);
      expect(notMember.status).toBe(404);
      expect((await notMember.json()).error.code).toBe('workspace_not_found');

      const crossed = await f.send(
        `/inbox/channels/whatsapp/connect/${started.attemptId}`,
        outsider.userId,
        'GET',
        undefined,
        `/api/workspaces/${outsider.workspaceId}`
      );
      expect(crossed.status).toBe(404);
      expect((await crossed.json()).error.code).toBe('not_found');

      expect((await f.readStatus(crypto.randomUUID())).status).toBe(404);
      expect((await f.readStatus('nope')).status).toBe(404);
      expect((await f.readStatus(started.attemptId, null)).status).toBe(401);
    });
  });

  describe('composition with the inbox router', () => {
    // The inbox router checks the session on everything under its prefix, so mount order decides whether
    // the ticket-authenticated route stays reachable. The staged composition mounts connect first.
    function inbox() {
      return new Hono().route(
        '/',
        createInboxRoutes({
          db: test.db,
          outbound: createOutbound(true),
          getSessionUser: async () => null,
          findMembership: async () => null,
        })
      );
    }

    it('keeps complete reachable without a session when connect is mounted before the inbox router', async () => {
      const { db } = test;
      const tenant = await connectTenant(db);
      const { gateway } = createSyntheticWhatsAppGateway();
      const { writer } = createRecordingCredentialWriter();
      const app = createConnectApp({ db, gateway, credentials: writer, mountLast: inbox() });
      const started = await app.request(
        `/api/workspaces/${tenant.workspaceId}/inbox/channels/whatsapp/connect`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', [USER_HEADER]: tenant.userId },
          body: JSON.stringify({ returnTarget: 'web' }),
        }
      );
      const ticket = ticketFromSetupUrl((await started.json()).setupUrl);
      const response = await app.request(
        `/api/workspaces/${tenant.workspaceId}/inbox/channels/whatsapp/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ticket,
            code: 'synthetic-ok',
            wabaId: syntheticMetaId(),
            phoneNumberId: syntheticMetaId(),
          }),
        }
      );
      expect(response.status).toBe(200);
    });

    it('is shadowed by the inbox session check when mounted after it, which is why order is staged', async () => {
      const { db } = test;
      const tenant = await connectTenant(db);
      const { gateway } = createSyntheticWhatsAppGateway();
      const { writer } = createRecordingCredentialWriter();
      const app = createConnectApp({ db, gateway, credentials: writer, mountFirst: inbox() });
      const response = await app.request(
        `/api/workspaces/${tenant.workspaceId}/inbox/channels/whatsapp/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      expect(response.status).toBe(401);
    });
  });

  it('keeps one tenant boundary: connecting in one workspace never touches another', async () => {
    const f = await fixture();
    const other = await connectTenant(test.db);
    const started = await f.startTicket();
    await f.complete(started.ticket);
    expect(await f.channelsOf(other.workspaceId)).toHaveLength(0);
    const attempts = await test.db
      .select({ workspaceId: inboxConnectAttempts.workspaceId })
      .from(inboxConnectAttempts)
      .where(and(eq(inboxConnectAttempts.workspaceId, other.workspaceId)));
    expect(attempts).toHaveLength(0);
  });
});
