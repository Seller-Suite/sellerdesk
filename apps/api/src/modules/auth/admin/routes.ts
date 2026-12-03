import { zValidator } from '@hono/zod-validator';
import { UserRole } from '@repo/contracts';
import { Hono } from 'hono';

import { ERROR_CODES, USERS_PAGE_QUERY, USERS_PAGE_SIZE } from './constants';
import type { AdminUsersDependencies } from './types';

/** Requires an administrator session and serves private, paginated user results. */
export function createAdminRoutes({ getSessionUser, listUsers }: AdminUsersDependencies) {
  return (
    new Hono()
      // Check the current session before validating or querying the user list.
      .use('*', async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        const user = await getSessionUser(c.req.raw.headers);

        if (!user) {
          return c.json(
            { error: { code: ERROR_CODES.UNAUTHORIZED, message: 'Sign in to continue.' } },
            401
          );
        }

        if (user.role !== UserRole.ADMIN) {
          return c.json(
            { error: { code: ERROR_CODES.FORBIDDEN, message: 'Administrator access required.' } },
            403
          );
        }

        return next();
      })
      .get(
        '/users',
        zValidator('query', USERS_PAGE_QUERY, (result, c) => {
          if (!result.success) {
            return c.json(
              { error: { code: ERROR_CODES.INVALID_PAGE, message: 'Choose a valid page.' } },
              400
            );
          }
          return undefined;
        }),
        // Read one extra row to determine whether another page exists.
        async (c) => {
          const { page } = c.req.valid('query');
          const users = await listUsers({
            limit: USERS_PAGE_SIZE + 1,
            offset: (page - 1) * USERS_PAGE_SIZE,
          });
          return c.json({
            users: users.slice(0, USERS_PAGE_SIZE),
            hasNextPage: users.length > USERS_PAGE_SIZE,
          });
        }
      )
  );
}
