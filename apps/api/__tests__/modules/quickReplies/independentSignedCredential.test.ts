import { Hono } from 'hono';
import { createApp } from '../../../src/app';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { createAuthService } from '../../../src/modules/auth/authService';
import { createSessionUserReader } from '../../../src/modules/auth/utils';
import { createQuickReplyReadRoutes } from '../../../src/modules/quickReplies/routes';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

it('verifies actual signed cookie through real Better Auth before the SQL actor locks, and refuses tampering', async () => {
  const baseURL = 'http://localhost:3001';
  const tables: Record<'user' | 'session' | 'account' | 'verification', Record<string, unknown>[]> =
    {
      user: [],
      session: [],
      account: [],
      verification: [],
    };
  const auth = createAuthService(memoryAdapter(tables), {
    baseURL,
    secret: 'synthetic-only-test-secret-more-than-32-characters',
    trustedOrigins: [baseURL],
    rateLimiter: createMemoryRateLimiter(),
    sendMail: async () => {
      throw new Error('Not requested');
    },
  });
  // This is an entirely local synthetic auth fixture, no external email or provider.
  const email = 'synthetic-quickreply@example.test';
  const user = await auth.$context.then(({ internalAdapter }) =>
    internalAdapter.createUser(
      { email, name: 'Synthetic reader', emailVerified: false },
      { method: 'email-otp' }
    )
  );
  const otp = await auth.api.createVerificationOTP({ body: { email, type: 'email-verification' } });
  const signIn = await auth.handler(
    new Request(baseURL + '/api/auth/email-otp/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp }),
    })
  );
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers
    .getSetCookie()
    .find((value) => value.startsWith('better-auth.session_token='))!
    .split(';')[0]!;
  const session = tables.session[0]!;
  const workspaceId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  const memberId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5e';
  let transactionActive = false;
  const params: unknown[][] = [];
  let ordinal = 0;
  const select = jest.fn(() => ({
    from: () => ({
      where: (condition: SQL) => {
        const step = ++ordinal;
        params.push(new PgDialect().sqlToQuery(condition).params);
        if (step === 1) return { for: async () => [{ id: workspaceId }] };
        if (step === 2) return { for: async () => [{ role: WorkspaceRole.AGENT }] };
        if (step === 3) return { for: async () => [{ id: session.id }] };
        if (step === 4) return { orderBy: () => ({ limit: async () => [] }) };
        if (step === 5) return Promise.resolve([{ id: session.id }]);
        throw new Error('Unexpected select');
      },
    }),
  }));
  const transaction = jest.fn(
    async (callback: (tx: { select: typeof select }) => Promise<unknown>) => {
      transactionActive = true;
      try {
        return await callback({ select });
      } finally {
        transactionActive = false;
      }
    }
  );
  const getSession = async (opts: Parameters<typeof auth.api.getSession>[0]) => {
    expect(transactionActive).toBe(false);
    return auth.api.getSession(opts);
  };
  const quickReplyReadRoutes = createQuickReplyReadRoutes({
    db: { transaction } as unknown as Database,
    getSession,
    getSessionUser: createSessionUserReader(getSession, { requireVerifiedEmail: false }),
    findMembership: async (workspace, actualUser) =>
      workspace === workspaceId && actualUser === user.id
        ? { memberId, role: WorkspaceRole.AGENT }
        : null,
  });
  const deps = {
    corsOrigins: [baseURL],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
  };
  const app = createApp({ ...deps, quickReplyReadRoutes });
  const path = '/api/workspaces/' + workspaceId + '/quick-replies/search';
  const preflight = await app.request(path, {
    method: 'OPTIONS',
    headers: {
      Origin: baseURL,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(baseURL);
  expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  expect(transaction).not.toHaveBeenCalled();
  expect((await createApp(deps).request(path, { method: 'POST' })).status).toBe(404);
  const request = (provided: string) =>
    app.request('/api/workspaces/' + workspaceId + '/quick-replies/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: provided },
      body: JSON.stringify({
        expectedUserId: user.id,
        expectedMemberId: memberId,
        expectedSessionId: session.id,
      }),
    });
  const good = await request(cookie);
  expect(good.status).toBe(200);
  expect(good.headers.get('Cache-Control')).toBe('private, no-store');
  expect(good.headers.get('X-Request-Id')).toBeTruthy();
  const body = await good.text();
  expect(body).not.toContain(String(session.token));
  expect(JSON.parse(body)).toMatchObject({
    userId: user.id,
    sessionId: session.id,
    workspaceId,
    memberId,
    items: [],
  });
  expect(params[2]).toEqual(expect.arrayContaining([session.id, user.id, session.token]));
  expect(params[4]).toEqual(expect.arrayContaining([session.id, user.id, session.token]));
  expect(transaction).toHaveBeenCalledTimes(1);
  const bad = await request(cookie + 'x');
  expect(bad.status).toBe(401);
  expect(transaction).toHaveBeenCalledTimes(1);
});
