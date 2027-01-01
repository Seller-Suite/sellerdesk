import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { inboxMessages, inboxOutbox, inboxSendAttempts, workspaceMembers } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApiClient } from '../../../../packages/api-client/src/client';
import {
  createActorBoundInboxOutboundClient,
  retryActorBoundInboxMessage,
  sendActorBoundInboxMessage,
} from '../../../../packages/api-client/src/inboxOutbound';
import { createApp } from '../../src/app';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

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

async function fixture(providerSends = false) {
  const { db } = test;
  const base = await inboxTenant(db);
  const receipt = await receive(base.workspaceId, db, {
    channelId: base.channelId,
    identityRef: '919999999999',
    providerMessageId: randomUUID(),
    origin: 'customer',
    kind: 'text',
    content: 'Synthetic incoming',
    providerCreatedAt: new Date(),
  });
  if (receipt.status !== 'inserted') throw new Error('Synthetic receipt failed');
  const outbound = createOutbound(providerSends);
  const send = jest.spyOn(outbound, 'sendMessage');
  const retry = jest.spyOn(outbound, 'retryMessage');
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db,
      outbound,
      getSessionUser: async () => ({ id: base.userId, name: 'Synthetic seller', role: 'user' }),
      findMembership: async (workspaceId) =>
        workspaceId.toLowerCase() === base.workspaceId.toLowerCase()
          ? { memberId: base.memberId, role: WorkspaceRole.AGENT }
          : null,
    })
  );
  const path = `/api/workspaces/${base.workspaceId}/inbox/conversations/${receipt.conversationId}/messages`;
  const actor = { expectedUserId: base.userId, expectedMemberId: base.memberId };
  const post = (suffix: string, body: unknown, uppercaseTarget = false) =>
    app.request(
      (uppercaseTarget
        ? path
            .replace(base.workspaceId, base.workspaceId.toUpperCase())
            .replace(receipt.conversationId, receipt.conversationId.toUpperCase())
        : path) + suffix,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }
    );
  return { ...base, conversationId: receipt.conversationId, actor, post, send, retry };
}

async function counts() {
  return {
    messages: (await test.db.select().from(inboxMessages)).filter((m) => m.origin === 'seller')
      .length,
    outbox: (await test.db.select().from(inboxOutbox)).length,
    attempts: (await test.db.select().from(inboxSendAttempts)).length,
  };
}

it('refuses absent, malformed, foreign member/user and extra private body fields before invoking the writer', async () => {
  const f = await fixture();
  const input = { text: 'Synthetic note', clientMessageId: randomUUID(), isPrivate: true };
  const empty = { messages: 0, outbox: 0, attempts: 0 };
  for (const [actor, status] of [
    [{}, 422],
    [{ ...f.actor, expectedMemberId: 'invalid' }, 422],
    [{ ...f.actor, expectedMemberId: randomUUID() }, 404],
    [{ ...f.actor, expectedUserId: randomUUID() }, 404],
    [{ ...f.actor, sessionId: 'not-a-server-proof' }, 422],
  ] as const) {
    const sent = await f.post('/actor-bound', { ...actor, input });
    expect(sent.status).toBe(status);
    expect(sent.headers.get('cache-control')).toContain('no-store');
    const retried = await f.post('/' + randomUUID() + '/retry/actor-bound', {
      ...actor,
      input: { acknowledgeDuplicate: false },
    });
    expect(retried.status).toBe(status);
    expect(retried.headers.get('cache-control')).toContain('no-store');
  }
  expect(f.send).not.toHaveBeenCalled();
  expect(f.retry).not.toHaveBeenCalled();
  expect(await counts()).toEqual(empty);
});

it('attests new note and canonical replay without any outbox, while leaving legacy contract unchanged', async () => {
  const f = await fixture();
  const input = { text: 'Synthetic note', clientMessageId: randomUUID(), isPrivate: true };
  const sent = await f.post('/actor-bound', { ...f.actor, input });
  expect(sent.status).toBe(201);
  expect(sent.headers.get('cache-control')).toContain('no-store');
  const answer = await sent.json();
  expect(answer).toMatchObject({
    workspaceId: f.workspaceId,
    userId: f.userId,
    memberId: f.memberId,
    clientMessageId: input.clientMessageId,
    result: { conversationId: f.conversationId, isPrivate: true, deliveryStatus: null },
  });
  const replay = await f.post('/actor-bound', { ...f.actor, input });
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(answer);
  const old = await f.post('', input);
  expect(old.status).toBe(200);
  expect(await old.json()).toEqual(answer.result);
  expect(await counts()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
  const gateOff = await f.post('/actor-bound', {
    ...f.actor,
    input: { ...input, isPrivate: false, clientMessageId: randomUUID() },
  });
  expect(gateOff.status).toBe(503);
  const retry = await f.post('/' + answer.result.id + '/retry/actor-bound', {
    ...f.actor,
    input: { acknowledgeDuplicate: false },
  });
  expect(retry.status).toBe(503);
  expect(await counts()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
});

it('does not bypass transactional current membership even when middleware returns an old membership', async () => {
  const f = await fixture();
  await test.db
    .update(workspaceMembers)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMembers.id, f.memberId));
  const response = await f.post('/actor-bound', {
    ...f.actor,
    input: { text: 'Synthetic note', clientMessageId: randomUUID(), isPrivate: true },
  });
  expect(response.status).toBe(404);
  expect(await counts()).toEqual({ messages: 0, outbox: 0, attempts: 0 });
});

it('synthetic acceptance queues once; strict retry reuses the same row, never invokes a provider', async () => {
  // No drain, credential or provider transport is created. The existing writer only writes to the disposable DB.
  const f = await fixture(true);
  const input = {
    text: 'Synthetic provider text',
    clientMessageId: randomUUID(),
    isPrivate: false,
  };
  const sent = await f.post('/actor-bound', { ...f.actor, input });
  expect(sent.status).toBe(202);
  const answer = await sent.json();
  const id: string = answer.result.id;
  expect(answer.result).toMatchObject({ deliveryStatus: 'pending', isPrivate: false });
  expect((await f.post('/actor-bound', { ...f.actor, input })).status).toBe(200);
  expect(await counts()).toEqual({ messages: 1, outbox: 1, attempts: 0 });
  await test.db
    .update(inboxMessages)
    .set({ deliveryStatus: 'failed' })
    .where(eq(inboxMessages.id, id));
  await test.db
    .update(inboxOutbox)
    .set({ status: 'failed' })
    .where(eq(inboxOutbox.inboxMessageId, id));
  const rejected = await f.post('/' + id + '/retry/actor-bound', {
    ...f.actor,
    expectedMemberId: randomUUID(),
    input: { acknowledgeDuplicate: false },
  });
  expect(rejected.status).toBe(404);
  expect(f.retry).not.toHaveBeenCalled();
  const retried = await f.post('/' + id + '/retry/actor-bound', {
    ...f.actor,
    input: { acknowledgeDuplicate: false },
  });
  expect(retried.status).toBe(202);
  expect(await retried.json()).toMatchObject({
    workspaceId: f.workspaceId,
    userId: f.userId,
    memberId: f.memberId,
    result: {
      id,
      conversationId: f.conversationId,
      deliveryStatus: 'pending',
      retryEligible: false,
    },
  });
  expect(await counts()).toEqual({ messages: 1, outbox: 1, attempts: 0 });
});

it('mounts the real app and typed native SDK; replacement credentials cannot write as a captured actor', async () => {
  const { db } = test;
  const actor = await inboxTenant(db);
  const replacement = await inboxTenant(db);
  // Both users have a valid membership in the same workspace; a workspace-only check would pass.
  await db.insert(workspaceMembers).values({
    workspaceId: actor.workspaceId,
    userId: replacement.userId,
    displayName: 'Synthetic second member',
    role: WorkspaceRole.AGENT,
    joinedAt: new Date(0),
  });
  const receipt = await receive(actor.workspaceId, db, {
    channelId: actor.channelId,
    identityRef: '919999999998',
    providerMessageId: randomUUID(),
    origin: 'customer',
    kind: 'text',
    content: 'Synthetic incoming',
    providerCreatedAt: new Date(),
  });
  if (receipt.status !== 'inserted') throw new Error('Synthetic receipt failed');
  const base = 'https://synthetic-api.invalid';
  const origin = 'https://synthetic-app.invalid';
  let cookie = 'TEST=actor';
  const deps = createWorkspacesDependencies(db, async (headers) => {
    const value = headers.get('Cookie');
    const id =
      value === 'TEST=actor'
        ? actor.userId
        : value === 'TEST=replacement'
          ? replacement.userId
          : null;
    return id ? { id, name: 'Synthetic session', role: 'user' } : null;
  });
  const outbound = createOutbound(false);
  const send = jest.spyOn(outbound, 'sendMessage');
  const retry = jest.spyOn(outbound, 'retryMessage');
  const app = createApp({
    corsOrigins: [origin],
    authHandler: new Hono() as never,
    productRoutes: new Hono() as never,
    workspaceRoutes: createWorkspaceRoutes(deps),
    inboxRoutes: createInboxRoutes({ ...deps, db, outbound }),
  });
  const transport: typeof fetch = jest.fn(async (input, init) => {
    const req = new Request(input, init);
    expect(new URL(req.url).origin).toBe(base);
    req.headers.set('Origin', origin);
    expect(req.headers.get('Cookie')).toBe(cookie);
    const response = await app.fetch(req);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    return response;
  });
  const auth = { usesBrowserCookies: false, getCookie: async () => cookie };
  const rootClient = createApiClient(base, { fetch: transport, auth });
  const client = createActorBoundInboxOutboundClient(rootClient, base, { fetch: transport, auth });
  const attempt = Object.freeze({
    client,
    rootClient,
    workspaceId: actor.workspaceId,
    conversationId: receipt.conversationId,
    userId: actor.userId,
    memberId: actor.memberId,
    sessionId: 'local-only-synthetic-session',
  });
  const input = { text: 'Synthetic note', isPrivate: true, clientMessageId: randomUUID() };
  const answer = await sendActorBoundInboxMessage(client, attempt, () => true, input);
  expect(answer).toMatchObject({
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    memberId: actor.memberId,
    status: 201,
    result: { conversationId: receipt.conversationId, deliveryStatus: null },
  });
  expect(await sendActorBoundInboxMessage(client, attempt, () => true, input)).toEqual({
    ...answer,
    status: 200,
  });
  cookie = 'TEST=replacement';
  // Even if caller liveness mistakenly remains true, the actual server rejects the exact old actor.
  await expect(
    sendActorBoundInboxMessage(client, attempt, () => true, {
      ...input,
      clientMessageId: randomUUID(),
    })
  ).rejects.toMatchObject({ status: 404, code: 'workspace_not_found' });
  await expect(
    retryActorBoundInboxMessage(client, attempt, () => true, answer.result.id, {
      acknowledgeDuplicate: false,
    })
  ).rejects.toMatchObject({ status: 404, code: 'workspace_not_found' });
  expect(send).toHaveBeenCalledTimes(2);
  expect(retry).not.toHaveBeenCalled();
  expect(await counts()).toEqual({ messages: 1, outbox: 0, attempts: 0 });
});

it('accepts uppercase UUID spelling for the same actor and target, preserving one canonical send and retry row', async () => {
  const f = await fixture(true);
  const upperActor = {
    expectedUserId: f.actor.expectedUserId.toUpperCase(),
    expectedMemberId: f.actor.expectedMemberId.toUpperCase(),
  };
  const input = {
    text: 'Synthetic casing replay',
    clientMessageId: 'eeeeeeee-1234-4abc-8def-aaaaaaaaaaaa'.toUpperCase(),
    isPrivate: false,
  };
  const first = await f.post('/actor-bound', { ...upperActor, input }, true);
  expect(first.status).toBe(202);
  const answer = await first.json();
  expect(answer.result.conversationId).toBe(f.conversationId);
  expect(answer.clientMessageId).toBe(input.clientMessageId.toLowerCase());
  const replay = await f.post('/actor-bound', {
    ...f.actor,
    input: { ...input, clientMessageId: input.clientMessageId.toLowerCase() },
  });
  expect(replay.status).toBe(200);
  expect((await replay.json()).result.id).toBe(answer.result.id);
  expect(await counts()).toEqual({ messages: 1, outbox: 1, attempts: 0 });
  await test.db
    .update(inboxMessages)
    .set({ deliveryStatus: 'failed' })
    .where(eq(inboxMessages.id, answer.result.id));
  await test.db
    .update(inboxOutbox)
    .set({ status: 'failed' })
    .where(eq(inboxOutbox.inboxMessageId, answer.result.id));
  const retry = await f.post(
    '/' + answer.result.id.toUpperCase() + '/retry/actor-bound',
    {
      ...upperActor,
      input: { acknowledgeDuplicate: false },
    },
    true
  );
  expect(retry.status).toBe(202);
  expect((await retry.json()).result).toMatchObject({
    id: answer.result.id,
    conversationId: f.conversationId,
    deliveryStatus: 'pending',
    retryEligible: false,
  });
  expect(await counts()).toEqual({ messages: 1, outbox: 1, attempts: 0 });
});
