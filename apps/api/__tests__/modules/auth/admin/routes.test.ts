import { UserRole, type UserDto } from '@repo/contracts';

import { Hono } from 'hono';

import { createAdminRoutes } from '../../../../src/modules/auth/admin/routes';

const path = '/api/auth/admin/users';
const account: UserDto = {
  id: '0b9c1c9e-6f0e-4a63-a6c3-3e9f1f8a2a11',
  name: 'Asha Rao',
  email: 'asha@example.com',
  emailVerified: false,
  role: UserRole.USER,
  createdAt: '2026-12-01T10:00:00.000Z',
};

/** Mounts the admin route with controlled session and user-query results. */
function setup(role: string | null, users: UserDto[] = []) {
  const listUsers = jest.fn(async () => users);
  const getSessionUser = jest.fn(async () => (role ? { role } : null));
  const app = new Hono().route('/api/auth/admin', createAdminRoutes({ getSessionUser, listUsers }));
  return { app, getSessionUser, listUsers };
}

describe('admin users API', () => {
  it.each([
    [null, 401],
    [UserRole.USER, 403],
  ] as const)('denies a session with role %s before querying users', async (role, status) => {
    const { app, listUsers } = setup(role);
    const response = await app.request(path, { headers: { 'x-role': 'admin' } });

    expect(response.status).toBe(status);
    expect(listUsers).not.toHaveBeenCalled();
  });

  it('returns a private page for a verified admin session', async () => {
    const { app, getSessionUser, listUsers } = setup(
      'admin',
      Array.from({ length: 51 }, () => account)
    );
    const response = await app.request(path + '?page=2', {
      headers: { Cookie: 'better-auth.session_token=test' },
    });
    const page = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(getSessionUser.mock.calls).toHaveLength(1);
    expect(listUsers).toHaveBeenCalledWith({ limit: 51, offset: 50 });
    expect(page.users).toHaveLength(50);
    expect(page.users[0]).toEqual(account);
    expect(page.hasNextPage).toBe(true);
  });

  it('rejects an invalid page number', async () => {
    const { app, listUsers } = setup(UserRole.ADMIN);

    expect((await app.request(path + '?page=0')).status).toBe(400);
    expect(listUsers).not.toHaveBeenCalled();
  });

  it.each([
    [null, 401],
    [UserRole.USER, 403],
    [UserRole.ADMIN, 200],
  ] as const)('marks every response private for role %s', async (role, status) => {
    const { app } = setup(role);
    const response = await app.request(path);

    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('refuses a non-administrator before it validates the page', async () => {
    const { app, listUsers } = setup(UserRole.USER);

    expect((await app.request(path + '?page=0')).status).toBe(403);
    expect(listUsers).not.toHaveBeenCalled();
  });

  it.each(['', 'ADMIN', 'superadmin', 'admin '])(
    'refuses the unknown role %j without reading users',
    async (role) => {
      const getSessionUser = jest.fn(async () => ({ role }));
      const listUsers = jest.fn(async () => []);
      const app = new Hono().route(
        '/api/auth/admin',
        createAdminRoutes({ getSessionUser, listUsers })
      );
      const response = await app.request(path);

      expect(response.status).toBe(403);
      expect(listUsers).not.toHaveBeenCalled();
    }
  );

  it('proves the session again on every request, so a revoked role loses the next read', async () => {
    const getSessionUser = jest
      .fn()
      .mockResolvedValueOnce({ role: UserRole.ADMIN })
      .mockResolvedValueOnce({ role: UserRole.USER })
      .mockResolvedValueOnce(null);
    const listUsers = jest.fn(async () => [account]);
    const app = new Hono().route(
      '/api/auth/admin',
      createAdminRoutes({ getSessionUser, listUsers })
    );

    expect((await app.request(path)).status).toBe(200);
    expect((await app.request(path)).status).toBe(403);
    expect((await app.request(path)).status).toBe(401);
    expect(getSessionUser).toHaveBeenCalledTimes(3);
    expect(listUsers).toHaveBeenCalledTimes(1);
  });

  it('judges each request by its own session credentials, never one carried over', async () => {
    const sessions: Record<string, { role: string } | null> = {
      'better-auth.session_token=admin': { role: UserRole.ADMIN },
      'better-auth.session_token=member': { role: UserRole.USER },
    };
    const getSessionUser = jest.fn(
      async (headers: Headers) => sessions[headers.get('Cookie') ?? ''] ?? null
    );
    const listUsers = jest.fn(async () => [account]);
    const app = new Hono().route(
      '/api/auth/admin',
      createAdminRoutes({ getSessionUser, listUsers })
    );
    const request = (cookie: string) => app.request(path, { headers: { Cookie: cookie } });

    expect((await request('better-auth.session_token=admin')).status).toBe(200);
    expect((await request('better-auth.session_token=member')).status).toBe(403);
    expect((await request('better-auth.session_token=expired')).status).toBe(401);
    expect((await request('better-auth.session_token=admin')).status).toBe(200);
    expect(listUsers).toHaveBeenCalledTimes(2);
  });

  it('does not read users when the session lookup fails', async () => {
    const getSessionUser = jest.fn(async () => {
      throw new Error('session store down');
    });
    const listUsers = jest.fn(async () => [account]);
    const app = new Hono().route(
      '/api/auth/admin',
      createAdminRoutes({ getSessionUser, listUsers })
    );
    app.onError((_error, c) => c.json({ error: 'internal' }, 500));
    const response = await app.request(path);

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('session store down');
    expect(listUsers).not.toHaveBeenCalled();
  });
});
