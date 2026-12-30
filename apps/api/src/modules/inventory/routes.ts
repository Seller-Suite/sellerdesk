import { zValidator } from '@hono/zod-validator';
import { API_ERROR_CODES, stockHistoryQuerySchema } from '@repo/contracts';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import { PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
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
import { INVENTORY_ROUTE_SEGMENTS, STOCK_HISTORY_MESSAGES } from './constants';
import { StockHistoryRequestError } from './errors';
import type { StockHistoryReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readStockHistory: StockHistoryReader;
};

/** Marks every response, including refusals, as private and uncacheable once the session has been checked. */
const noStore = createMiddleware<WorkspaceContext>(async (c, next) => {
  await next();
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
});

/**
 * Mounts the authenticated, read-only stock movement history under a workspace. It needs `products.read`
 * on a verified active membership and has no write path, so no write gate applies.
 */
export function createInventoryRoutes({
  getSessionUser,
  findMembership,
  readStockHistory,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${INVENTORY_ROUTE_SEGMENTS.INVENTORY}`)
    .onError((error, c) => {
      if (!(error instanceof StockHistoryRequestError)) {
        throw error;
      }
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error.kind === 'forbidden') {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, STOCK_HISTORY_MESSAGES.FORBIDDEN);
      }
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        STOCK_HISTORY_MESSAGES.VALIDATION_FAILED,
        error.fields
      );
    })
    .use('*', requireAuth(getSessionUser), noStore, requireWorkspace(findMembership))
    .get(
      `/${INVENTORY_ROUTE_SEGMENTS.STOCK_MOVEMENTS}`,
      requirePermission('products.read'),
      zValidator('query', stockHistoryQuerySchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            STOCK_HISTORY_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        // Tenant, member and permissions come from the validated session; the query carries only filters.
        const { workspaceId, memberId, permissions } = c.get('workspace');
        return c.json(
          await readStockHistory({
            userId: c.get('user').id,
            workspaceId,
            memberId,
            permissions,
            query: c.req.valid('query'),
          })
        );
      }
    );
}
