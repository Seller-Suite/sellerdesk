import { createHash, randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { inboxMessages, inboxOutbox } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import Redis from 'ioredis';
import { createAdmissionBudget } from '../../src/modules/inbox/admissionBudget';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

let test: TestDatabase;
let redis: Redis;
let secondRedis: Redis;

// Explicitly require an isolated loopback test Redis database. No destructive
// Redis commands are used: keys belong to random namespaces and expire naturally.
function testRedisUrl() {
  const value = process.env.TEST_REDIS_URL;
  if (!value || value === process.env.REDIS_URL) throw new Error('Set an isolated TEST_REDIS_URL');
  const url = new URL(value);
  if (
    url.protocol !== 'redis:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !url.port ||
    url.pathname !== '/15' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('TEST_REDIS_URL must address local Redis database 15 without overrides');
  return value;
}

beforeAll(async () => {
  const url = testRedisUrl();
  const options = {
    lazyConnect: true,
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    connectTimeout: 1000,
    commandTimeout: 1000,
  };
  redis = new Redis(url, options);
  secondRedis = new Redis(url, options);
  // No skip: missing service or connection failure fails this dedicated suite.
  await Promise.all([redis.connect(), secondRedis.connect()]);
  test = await createTestDatabase();
});

afterAll(async () => {
  redis?.disconnect();
  secondRedis?.disconnect();
  await test?.dispose();
});

it('atomically admits concurrent requests from two connections without consuming a refused scope', async () => {
  const namespace = randomUUID();
  const limits = { namespace, memberLimit: 1, workspaceLimit: 2 };
  const clients = [
    createAdmissionBudget({ redis, ...limits }),
    createAdmissionBudget({ redis: secondRedis, ...limits }),
  ];
  const workspace = randomUUID();
  const actor = randomUUID();
  const simultaneous = await Promise.allSettled(
    Array.from({ length: 12 }, (_, i) => clients[i % 2]!(workspace, actor))
  );
  expect(simultaneous.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  for (const result of simultaneous) {
    if (result.status === 'rejected') expect(result.reason.message).toBe('rate_limited');
  }
  // Member exhaustion did not consume the workspace's second point.
  await expect(clients[1]!(workspace, randomUUID())).resolves.toBeUndefined();
  const refusedMember = randomUUID();
  await expect(clients[0]!(workspace, refusedMember)).rejects.toThrow('rate_limited');
  // Simultaneous distinct members exercise the workspace limit itself, with no
  // member counter written for a request denied by that shared limit.
  const otherWorkspace = randomUUID();
  const actors = Array.from({ length: 12 }, () => randomUUID());
  const crowded = await Promise.allSettled(
    actors.map((member, i) => clients[i % 2]!(otherWorkspace, member))
  );
  expect(crowded.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const hash = await redis.hgetall(
    `inbox:admission:${digest(JSON.stringify([namespace, otherWorkspace]))}`
  );
  expect(hash.workspace).toBe('2');
  expect(Object.keys(hash)).toHaveLength(3);
  crowded.forEach((result, i) => {
    if (result.status === 'rejected') {
      expect(result.reason.message).toBe('rate_limited');
      expect(hash[`member:${digest(actors[i]!)}`]).toBeUndefined();
    }
  });
  // The workspace's refusal cannot consume the member point in another workspace.
  await expect(clients[0]!(randomUUID(), refusedMember)).resolves.toBeUndefined();
});

it('rejects real provider sends and retry before writes; replay and notes do not charge', async () => {
  const { db } = test;
  const tenant = await inboxTenant(db);
  const inbound = await receive(tenant.workspaceId, db, {
    channelId: tenant.channelId,
    providerMessageId: randomUUID(),
    kind: 'text',
    origin: 'customer',
    content: 'Synthetic inbound',
    identityRef: '919999999999',
    providerCreatedAt: new Date(Date.now() - 1000),
  });
  if (inbound.status !== 'inserted') throw new Error('Fixture failed');
  const namespace = randomUUID();
  const admission = createAdmissionBudget({
    redis,
    namespace,
    memberLimit: 1,
    workspaceLimit: 1,
  });
  const unavailable = createAdmissionBudget({ redis, namespace: randomUUID() });

  const appFor = (budget: typeof admission) =>
    new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(true, budget),
        getSessionUser: async () => ({ id: tenant.userId, name: 'Synthetic', role: 'user' }),
        findMembership: async (id) =>
          id === tenant.workspaceId
            ? { memberId: tenant.memberId, role: WorkspaceRole.AGENT }
            : null,
      })
    );
  const app = appFor(admission);
  const path = `/api/workspaces/${tenant.workspaceId}/inbox/conversations/${inbound.conversationId}/messages`;
  const post = (router: typeof app, suffix: string, body: object) =>
    router.request(path + suffix, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const snapshot = async () => ({
    messages: await db.select().from(inboxMessages),
    outbox: await db.select().from(inboxOutbox),
  });
  const first = { clientMessageId: randomUUID(), text: 'Synthetic reply' };
  const accepted = await post(app, '', first);
  expect(accepted.status).toBe(202);
  const acceptedBody = await accepted.json();
  const before = await snapshot();
  const exhausted = await post(app, '', { ...first, clientMessageId: randomUUID() });
  expect(exhausted.status).toBe(429);
  expect(exhausted.headers.get('Retry-After')).toBe('60');
  expect((await exhausted.json()).error.code).toBe('rate_limited');
  expect(await snapshot()).toEqual(before);

  const unavailableResult = await post(appFor(unavailable), '', {
    ...first,
    clientMessageId: randomUUID(),
  });
  expect(unavailableResult.status).toBe(503);
  expect(unavailableResult.headers.get('Retry-After')).toBeNull();
  expect((await unavailableResult.json()).error.code).toBe('service_unavailable');
  expect(await snapshot()).toEqual(before);

  expect((await post(app, '', first)).status).toBe(200);
  expect(await snapshot()).toEqual(before);
  const note = await post(app, '', { ...first, clientMessageId: randomUUID(), isPrivate: true });
  expect(note.status).toBe(201);
  expect((await snapshot()).outbox).toEqual(before.outbox);

  // Simulate a known failed attempt using only the disposable fixture database.
  await db
    .update(inboxOutbox)
    .set({ status: 'failed' })
    .where(eq(inboxOutbox.inboxMessageId, acceptedBody.id));
  await db
    .update(inboxMessages)
    .set({ deliveryStatus: 'failed' })
    .where(eq(inboxMessages.id, acceptedBody.id));
  const beforeRetry = await snapshot();
  const retry = await post(app, `/${acceptedBody.id}/retry`, {});
  expect(retry.status).toBe(429);
  expect(retry.headers.get('Retry-After')).toBe('60');
  expect(await snapshot()).toEqual(beforeRetry);
});
