import { WorkspaceRole } from '@repo/contracts';
import { inboxChannelCredentials, inboxChannels } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createSyntheticWhatsAppGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import {
  addMember,
  connectTenant,
  createConnectApp,
  createRecordingCredentialWriter,
  syntheticMetaId,
  ticketFromSetupUrl,
  USER_HEADER,
} from '../utils/whatsappConnectFixtures';

describe('composed synthetic WhatsApp lifecycle', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  it('reads the completed setup, disconnects, rejects a superseded reconnect and reconnects the same channel', async () => {
    const { db } = test;
    const first = await connectTenant(db);
    const second = await addMember(db, first.workspaceId, WorkspaceRole.ADMIN);
    const { gateway, calls } = createSyntheticWhatsAppGateway();
    const { writer, writes } = createRecordingCredentialWriter();
    const inbox = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(true),
        getSessionUser: async () => null,
        findMembership: async () => null,
      })
    );
    const app = createConnectApp({ db, gateway, credentials: writer, mountLast: inbox });
    const base = `/api/workspaces/${first.workspaceId}/inbox/channels/whatsapp`;
    async function request(path: string, method: string, user: string | null, body?: object) {
      const result = await app.request(base + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { [USER_HEADER]: user } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(result.headers.get('Cache-Control')).toBe('private, no-store');
      return result;
    }
    async function start(user: string, reconnectChannelId?: string) {
      const response = await request('/connect', 'POST', user, {
        returnTarget: 'web',
        ...(reconnectChannelId ? { reconnectChannelId } : {}),
      });
      expect(response.status).toBe(201);
      const result = await response.json();
      return { attemptId: result.attemptId as string, ticket: ticketFromSetupUrl(result.setupUrl) };
    }
    const wabaId = syntheticMetaId();
    const phoneNumberId = syntheticMetaId();
    const complete = (ticket: string) =>
      request('/complete', 'POST', null, { ticket, code: 'synthetic-ok', wabaId, phoneNumberId });
    const read = (attemptId: string, user: string) => request(`/connect/${attemptId}`, 'GET', user);
    const setup = await start(first.userId);
    expect((await read(setup.attemptId, second.userId)).status).toBe(404);
    expect(await (await complete(setup.ticket)).json()).toMatchObject({
      status: 'completed',
      attemptId: setup.attemptId,
    });
    const status = await read(setup.attemptId, first.userId);
    expect(status.status).toBe(200);
    const { resultChannelId } = await status.json();
    expect(typeof resultChannelId).toBe('string');
    expect(calls.map(({ step }) => step)).toEqual([
      'exchangeCode',
      'discoverNumber',
      'subscribeApp',
      'readSubscriptions',
      'readHealth',
    ]);
    expect((await read(setup.attemptId, second.userId)).status).toBe(404);
    expect(await (await request(`/${resultChannelId}`, 'DELETE', second.userId)).json()).toEqual({
      channelId: resultChannelId,
      status: 'disconnected',
    });
    expect(
      await db
        .select()
        .from(inboxChannelCredentials)
        .where(eq(inboxChannelCredentials.channelId, resultChannelId))
    ).toHaveLength(0);
    const superseded = await start(first.userId, resultChannelId);
    const reconnect = await start(second.userId, resultChannelId);
    expect((await complete(superseded.ticket)).status).toBe(409);
    expect((await read(reconnect.attemptId, first.userId)).status).toBe(404);
    expect(calls).toHaveLength(5);
    expect(await (await complete(reconnect.ticket)).json()).toMatchObject({
      status: 'completed',
      attemptId: reconnect.attemptId,
    });
    expect(await (await read(reconnect.attemptId, second.userId)).json()).toMatchObject({
      status: 'completed',
      resultChannelId,
    });
    const channels = await db
      .select()
      .from(inboxChannels)
      .where(eq(inboxChannels.workspaceId, first.workspaceId));
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      id: resultChannelId,
      status: 'connected',
      providerIdentityRef: phoneNumberId,
    });
    expect(writes).toHaveLength(2);
    expect(calls).toHaveLength(10);
  });
});
