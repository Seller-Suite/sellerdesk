import { createAdminUsersDependencies } from '../../../../src/modules/auth/admin/utils';

jest.mock('@repo/database', () => ({ users: {} }));
jest.mock('drizzle-orm', () => ({ desc: jest.fn() }));

const sessionFor = (emailVerified: boolean) => async () =>
  ({ user: { id: 'user-1', name: 'Asha', role: 'admin', emailVerified } }) as never;

describe('createAdminUsersDependencies', () => {
  it('refuses an admin whose email is not verified, even though workspaces do not require it', async () => {
    const { getSessionUser } = createAdminUsersDependencies({} as never, sessionFor(false));
    expect(await getSessionUser(new Headers())).toBeNull();
  });

  it('accepts an admin whose email is verified', async () => {
    const { getSessionUser } = createAdminUsersDependencies({} as never, sessionFor(true));
    expect(await getSessionUser(new Headers())).toEqual({
      id: 'user-1',
      name: 'Asha',
      role: 'admin',
    });
  });
});
