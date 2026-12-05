import { Hono } from 'hono';

import { requireAuth } from '../../src/middleware/requireAuth';
import type { AuthContext } from '../../src/middleware/types';
import { TEST_USER } from '../utils/workspaceTestApp';

/** Mounts a route behind requireAuth with a controlled session result. */
function setup(user: typeof TEST_USER | null) {
  const getSessionUser = jest.fn(async () => user);
  const app = new Hono<AuthContext>()
    .use('*', requireAuth(getSessionUser))
    .get('/me', (c) => c.json({ id: c.get('user').id }));
  return { app, getSessionUser };
}

describe('requireAuth', () => {
  it('returns 401 unauthorized without a verified session, and never reaches the handler', async () => {
    const { app } = setup(null);
    const response = await app.request('/me');

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: 'unauthorized', message: 'Sign in to continue.' },
    });
  });

  it('marks even the 401 response private and uncached', async () => {
    const { app } = setup(null);
    const response = await app.request('/me');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('passes the request headers to the session reader and exposes the user', async () => {
    const { app, getSessionUser } = setup(TEST_USER);
    const response = await app.request('/me', { headers: { cookie: 'session=abc' } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: TEST_USER.id });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const [headers] = getSessionUser.mock.calls[0] as unknown as [Headers];
    expect(headers.get('cookie')).toBe('session=abc');
  });
});
