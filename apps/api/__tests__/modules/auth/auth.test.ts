import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';
import { WorkspaceRole } from '@repo/contracts';
import { randomUUID } from 'node:crypto';

import { createApp } from '../../../src/app';
import { createOtpGuards } from '../../../src/modules/auth/otp/guards';
import { createAuthRouter } from '../../../src/modules/auth/router';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

const origin = 'http://localhost:8081';

/** Mounts the real auth router with stubbed Better Auth and database access. */
function setupApp(memberId?: string) {
  const { db } = createFakeDatabase([
    [{ joinedAt: new Date(0) }],
    [{ all: 0, unread: 0, resolved: 0, needsAction: 0 }],
  ]);
  const inboxRoutes = createInboxRoutes({
    db,
    getSessionUser: async () => (memberId ? { id: 'user', name: 'Seller', role: 'user' } : null),
    findMembership: async () => (memberId ? { memberId, role: WorkspaceRole.AGENT } : null),
  });
  const authHandler = jest.fn(async (request: Request) =>
    Response.json({ path: new URL(request.url).pathname, method: request.method })
  );
  return {
    app: createApp({
      inboxRoutes,
      corsOrigins: [origin],
      authHandler: createAuthRouter({
        auth: { handler: authHandler, api: { getSession: async () => null } },
        db,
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

describe('auth routing', () => {
  it('mounts inbox counts behind session auth before the broader workspace router', async () => {
    const path = '/api/workspaces/' + randomUUID() + '/inbox/counts';
    expect((await setupApp().app.request(path)).status).toBe(401);
    const memberId = randomUUID();
    const { app, authHandler } = setupApp(memberId);
    const result = await app.request(path);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      currentMemberId: memberId,
      all: 0,
      unread: 0,
      resolved: 0,
      needsAction: 0,
    });
    expect(authHandler).not.toHaveBeenCalled();
  });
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
