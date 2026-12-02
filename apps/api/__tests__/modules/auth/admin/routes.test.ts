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
});
