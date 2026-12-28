import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  catalogListQuerySchema,
  catalogVariantsQuerySchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context } from 'hono';

import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { PRODUCT_MESSAGES } from '../productManagement/constants';
import { ProductRequestError } from '../productManagement/errors';
import { createProductInputSchema } from '../productManagement/schema';
import type { ProductCreator } from '../productManagement/types';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { listProducts, listVariants } from './queries';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  createProduct: ProductCreator;
  /** Off by default: until catalog write governance is approved, no product is written. */
  createEnabled: boolean;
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

/** Maps a refused product request to its error envelope; any other error is rethrown to the app handler. */
function respondToProductRequestError(error: Error, c: Context) {
  if (!(error instanceof ProductRequestError)) {
    throw error;
  }
  switch (error.kind) {
    case 'forbidden':
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, PRODUCT_MESSAGES.FORBIDDEN);
    case 'sku_conflict':
      return jsonError(
        c,
        409,
        API_ERROR_CODES.SKU_CONFLICT,
        PRODUCT_MESSAGES.SKU_CONFLICT,
        error.fields
      );
    case 'idempotency_conflict':
      return jsonError(
        c,
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
        PRODUCT_MESSAGES.IDEMPOTENCY_CONFLICT
      );
    case 'validation_failed':
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        PRODUCT_MESSAGES.VALIDATION_FAILED,
        error.fields
      );
  }
}

/** Mount at / before the general workspace router; reads need products.read and the create needs products.write, both on verified active membership. */
export function createProductRoutes({
  db,
  getSessionUser,
  findMembership,
  createProduct,
  createEnabled,
}: Dependencies) {
  const read = requirePermission('products.read');
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/products`)
    .onError(respondToProductRequestError)
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .get('/', read, zValidator('query', catalogListQuerySchema, validate), async (c) =>
      c.json(await listProducts(db, c.get('workspace').workspaceId, c.req.valid('query')))
    )
    .get('/variants', read, zValidator('query', catalogVariantsQuerySchema, validate), async (c) =>
      c.json(await listVariants(db, c.get('workspace').workspaceId, c.req.valid('query')))
    )
    .post(
      '/',
      requirePermission('products.write'),
      async (c, next) => {
        // Refuse before reading the body or touching the database when catalog writes are gated off.
        if (!createEnabled) {
          return jsonError(
            c,
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE,
            PRODUCT_MESSAGES.WRITES_DISABLED
          );
        }
        await next();
        return undefined;
      },
      async (c, next) => {
        // Only after the gate: a missing or malformed key is refused before the body is read or the database touched.
        const idempotencyKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
        if (idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            PRODUCT_MESSAGES.VALIDATION_FAILED,
            { [IDEMPOTENCY_KEY_HEADER]: PRODUCT_MESSAGES.IDEMPOTENCY_KEY_REQUIRED }
          );
        }
        await next();
        return undefined;
      },
      requireJsonBody,
      zValidator('json', createProductInputSchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            PRODUCT_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        // The workspace and member come from the verified membership, never from the body or path alone.
        const { workspaceId, memberId } = c.get('workspace');
        const { product, replayed } = await createProduct({
          actor: { workspaceId, memberId, userId: c.get('user').id },
          // The header was validated above, so it is present here.
          idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER)!,
          input: c.req.valid('json'),
        });
        return c.json({ product }, replayed ? 200 : 201);
      }
    );
}
