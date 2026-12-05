import { WorkspaceRole } from '@repo/contracts';
import { Hono, type MiddlewareHandler } from 'hono';

import type { SessionUser, WorkspaceContext } from '../../src/middleware/types';

export const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const MEMBER_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
export const TEST_USER: SessionUser = { id: 'user-1', name: 'Asha Rao', role: 'user' };
export const OWNER_MEMBERSHIP = { memberId: MEMBER_ID, role: WorkspaceRole.OWNER };

/** A hono app that signs in TEST_USER, then runs the given middleware ahead of a handler that echoes the workspace. */
export function createMiddlewareApp(...middleware: MiddlewareHandler<WorkspaceContext>[]) {
  return new Hono<WorkspaceContext>()
    .use('*', async (c, next) => {
      c.set('user', TEST_USER);
      return next();
    })
    .use('/:workspaceId/*', ...middleware)
    .get('/:workspaceId/ping', (c) => c.json({ workspace: c.get('workspace') ?? null }));
}
