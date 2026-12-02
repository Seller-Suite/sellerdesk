import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { createAdminRoutes } from './admin/routes';
import { createAdminUsersDependencies } from './admin/utils';
import { createAuthDispatcher } from './authDispatcher';
import { AUTH_BODY_LIMIT } from './constants';
import type { AuthRouterOptions } from './types';

/** Mounts auth endpoints with the supplied session and database dependencies. */
export function createAuthRouter({
  auth,
  db,
  socialProviders,
  ...requestOptions
}: AuthRouterOptions) {
  const dispatchAuthRequest = createAuthDispatcher(auth.handler, requestOptions);
  const adminRoutes = createAdminRoutes(createAdminUsersDependencies(db, auth.api.getSession));

  return new Hono()
    .use('*', bodyLimit({ maxSize: AUTH_BODY_LIMIT }))
    .get('/providers', (c) => c.json({ providers: socialProviders }))
    .route('/admin', adminRoutes)
    .on(['GET', 'POST'], '/*', (c) => dispatchAuthRequest(c.req.raw));
}
