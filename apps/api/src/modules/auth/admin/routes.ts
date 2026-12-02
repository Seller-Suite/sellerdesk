import { zValidator } from '@hono/zod-validator';
import { UserRole, type UserDto } from '@repo/contracts';
import { Hono } from 'hono';
import { z } from 'zod';

import { adminErrorCode, adminUsersPageSize } from './constants';

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
});

export type AdminUsersDependencies = {
  getSessionUser: (headers: Headers) => Promise<{ role: string } | null>;
  listUsers: (pagination: { limit: number; offset: number }) => Promise<UserDto[]>;
};

export function createAdminRoutes({ getSessionUser, listUsers }: AdminUsersDependencies) {
  return new Hono()
    .use('*', async (c, next) => {
      c.header('Cache-Control', 'private, no-store');
      const user = await getSessionUser(c.req.raw.headers);

      if (!user) {
        return c.json(
          { error: { code: adminErrorCode.UNAUTHORIZED, message: 'Sign in to continue.' } },
          401
        );
      }

      if (user.role !== UserRole.ADMIN) {
        return c.json(
          { error: { code: adminErrorCode.FORBIDDEN, message: 'Administrator access required.' } },
          403
        );
      }

      return next();
    })
    .get(
      '/users',
      zValidator('query', pageQuery, (result, c) => {
        if (!result.success) {
          return c.json(
            { error: { code: adminErrorCode.INVALID_PAGE, message: 'Choose a valid page.' } },
            400
          );
        }
        return undefined;
      }),
      async (c) => {
        const { page } = c.req.valid('query');
        const users = await listUsers({
          limit: adminUsersPageSize + 1,
          offset: (page - 1) * adminUsersPageSize,
        });
        return c.json({
          users: users.slice(0, adminUsersPageSize),
          hasNextPage: users.length > adminUsersPageSize,
        });
      }
    );
}
