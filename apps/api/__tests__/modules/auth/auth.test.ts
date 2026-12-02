import { createApp } from '../../../src/app';

const origin = 'http://localhost:8081';

function setupApp() {
  const authHandler = jest.fn(async (request: Request) =>
    Response.json({ path: new URL(request.url).pathname, method: request.method })
  );
  return {
    app: createApp({
      corsOrigins: [origin],
      authHandler,
      adminUsers: { getSessionUser: async () => null, listUsers: async () => [] },
    }),
    authHandler,
  };
}

describe('auth routing', () => {
  it.each(['GET', 'POST'])('closes the starter public /auth endpoint for %s', async (method) => {
    const { app, authHandler } = setupApp();

    expect((await app.request('/auth', { method })).status).toBe(404);
    expect(authHandler).not.toHaveBeenCalled();
  });

  it('passes auth requests through and permits cookies for the web app', async () => {
    const { app, authHandler } = setupApp();

    const result = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: '{}',
    });

    expect(result.status).toBe(200);
    expect(result.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(result.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(authHandler).toHaveBeenCalledTimes(1);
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
