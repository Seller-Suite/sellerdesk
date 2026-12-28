import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  catalogListQuerySchema,
  catalogVariantsQuerySchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context } from 'hono';

import { requireAuth } from '../../middleware/requireAuth';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { listProducts, listVariants } from './queries';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
};

/** Returns the standard error envelope for invalid filters instead of querying the database. */
function validate(
  result: { success: boolean; error?: { issues: Parameters<typeof toFieldMessages>[0] } },
  c: Context
) {
  if (!result.success)
    return jsonError(
      c,
      422,
      API_ERROR_CODES.VALIDATION_FAILED,
      'Check the request.',
      result.error ? toFieldMessages(result.error.issues) : undefined
    );
  return undefined;
}

/** Mount at / before the general workspace router; all reads use verified active membership. */
export function createProductRoutes({ db, getSessionUser, findMembership }: Dependencies) {
  const read = requirePermission('products.read');
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/products`)
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .get('/', read, zValidator('query', catalogListQuerySchema, validate), async (c) =>
      c.json(await listProducts(db, c.get('workspace').workspaceId, c.req.valid('query')))
    )
    .get('/variants', read, zValidator('query', catalogVariantsQuerySchema, validate), async (c) =>
      c.json(await listVariants(db, c.get('workspace').workspaceId, c.req.valid('query')))
    );
}
