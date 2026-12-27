import { createDatabase } from '@repo/database';

import { createApp } from '../../../src/app';
import { metaWebhook } from '../../../src/webhooks/metaWebhook';
import { PROVIDER, signed } from '../../utils/webhookFixtures';
import { createOtpGuards } from '../../../src/modules/auth/otp/guards';
import { createAuthRouter } from '../../../src/modules/auth/router';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

jest.mock('@repo/database', () => ({
  createDatabase: () => ({ db: { select: jest.fn() } }),
}));

const origin = 'http://localhost:8081';

/** Mounts the real auth router with stubbed Better Auth and database access. */
function setupApp() {
  const authHandler = jest.fn(async (request: Request) =>
    Response.json({ path: new URL(request.url).pathname, method: request.method })
  );
  return {
    app: createApp({
      corsOrigins: [origin],
      webhookRoutes: metaWebhook({
        db: createDatabase('postgres://user:pass@localhost:5432/example').db,
        provider: PROVIDER,
      }),
      authHandler: createAuthRouter({
        auth: { handler: authHandler, api: { getSession: async () => null } },
        db: createDatabase('postgres://user:pass@localhost:5432/example').db,
        socialProviders: [],
        mailEnabled: false,
        otpGuards: createOtpGuards(createMemoryRateLimiter()),
        findEmailAccount: async () => null,
      }),
      workspaceRoutes: createWorkspaceRoutes({
        getSessionUser: async () => null,
        findMembership: async () => null,
        listWorkspaces: async () => [],
        createWorkspace: async () => ({
          status: 'limit_reached',
          limitKey: 'workspaces.max',
          limit: 0,
          current: 0,
        }),
        listMembers: async () => [],
      }),
    }),
    authHandler,
  };
}

it('mounts the signed webhook outside the auth dispatcher', async () => {
  const { app, authHandler } = setupApp();
  const path = '/webhooks/meta/whatsapp';
  const query = '?hub.mode=subscribe&hub.verify_token=fixture&hub.challenge=42';
  expect(await (await app.request(path + query)).text()).toBe('42');
  const post = signed('{"object":"whatsapp_business_account","entry":[]}');
  expect((await app.request(path, post)).status).toBe(200);
  expect((await app.request(path, { ...post, body: post.body + ' ' })).status).toBe(401);
  expect(authHandler).not.toHaveBeenCalled();
});

describe('auth routing', () => {
  it.each(['GET', 'POST'])('closes the starter public /auth endpoint for %s', async (method) => {
    const { app, authHandler } = setupApp();

    expect((await app.request('/auth', { method })).status).toBe(404);
    expect(authHandler).not.toHaveBeenCalled();
  });

  it('passes auth requests through and permits cookies for the web app', async () => {
    const { app, authHandler } = setupApp();

    const result = await app.request('/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'asha@example.com', code: '123456' }),
    });

    expect(result.status).toBe(200);
    expect(result.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(result.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(authHandler).toHaveBeenCalledTimes(1);
  });

  it('serves the admin list only under the auth prefix', async () => {
    const { app, authHandler } = setupApp();

    expect((await app.request('/api/auth/admin/users')).status).toBe(401);
    expect((await app.request('/api/admin/users')).status).toBe(404);
    expect(authHandler).not.toHaveBeenCalled();
  });

  it('denies CORS to origins outside the allowlist', async () => {
    const { app } = setupApp();

    const result = await app.request('/api/auth/get-session', {
      headers: { Origin: 'https://other.example' },
    });

    expect(result.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('keeps the health check accessible without a session', async () => {
    const { app } = setupApp();

    expect(await (await app.request('/health')).json()).toEqual({ status: 'ok' });
  });
});
