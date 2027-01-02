import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  catalogListQuerySchema,
  editProductMetadataInputSchema,
  productMetadataReadinessQuerySchema,
  catalogVariantsQuerySchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';

import { AUTH_MESSAGES } from '../../middleware/constants';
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
import { PRODUCT_MESSAGES, STOCK_ADJUSTMENTS_SEGMENT } from '../productManagement/constants';
import { ProductRequestError } from '../productManagement/errors';
import {
  editProductMetadata,
  ProductMetadataEditError,
} from '../productManagement/editProductMetadata';
import { catalogWritePolicy } from '../productManagement/policy';
import {
  readProductMetadata,
  readProductMetadataReadiness,
} from '../productManagement/readProductMetadata';
import { adjustStockInputSchema, createProductInputSchema } from '../productManagement/schema';
import type { ProductCreator, StockAdjuster } from '../productManagement/types';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { CatalogReadRefusal } from './errors';
import { listProducts, listVariants, listOptionNames, listOptionValues } from './queries';
import type { CatalogReadActor, CatalogReadRefusalKind } from './types';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  createProduct: ProductCreator;
  adjustStock: StockAdjuster;
  /** Off by default: until catalog write governance is approved, no product is created. Stock adjustment has its own gate. */
  createEnabled: boolean;
  /** Its own default-off gate: enabling product creation never enables stock adjustment. */
  stockAdjustEnabled: boolean;
  /** Independent opt-in, never inherits create activation. */
  metadataEditEnabled?: boolean;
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
    case 'not_found':
      return jsonError(
        c,
        404,
        API_ERROR_CODES.NOT_FOUND,
        PRODUCT_MESSAGES.VARIANT_NOT_FOUND,
        error.fields
      );
    case 'stock_conflict':
      return jsonError(
        c,
        409,
        API_ERROR_CODES.STOCK_CONFLICT,
        PRODUCT_MESSAGES.STOCK_CONFLICT,
        error.fields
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

/** Builds the exact session actor of a catalog read from the verified request context, never from the path or a client value. */
function readActor(c: Context<WorkspaceContext>): CatalogReadActor {
  const { workspaceId, memberId, permissions } = c.get('workspace');
  return { workspaceId, memberId, actorUserId: c.get('user').id, permissions };
}

/** Runs a catalog read, returning its page or, when the actor is refused inside the read snapshot, only the refusal kind. */
async function readOrRefusal<T>(read: () => Promise<T>) {
  try {
    return { page: await read() };
  } catch (error) {
    if (error instanceof CatalogReadRefusal) return { refusal: error.kind };
    throw error;
  }
}

/** Gives a refused catalog read the guards' own envelope (403 without the permission, otherwise 404), with literal statuses so the page's response type stays exact. */
function respondToCatalogRefusal(c: Context<WorkspaceContext>, refusal: CatalogReadRefusalKind) {
  if (refusal === 'forbidden') {
    return c.json(
      { error: { code: API_ERROR_CODES.FORBIDDEN, message: AUTH_MESSAGES.FORBIDDEN } },
      403
    );
  }
  return c.json(
    {
      error: {
        code: API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        message: AUTH_MESSAGES.WORKSPACE_NOT_FOUND,
      },
    },
    404
  );
}

/** Refuses before reading the body or touching the database when catalog writes are gated off. */
function refuseWhenDisabled(enabled: boolean, message: string) {
  return async (c: Context, next: Next) => {
    if (!enabled) {
      return jsonError(c, 503, API_ERROR_CODES.SERVICE_UNAVAILABLE, message);
    }
    await next();
    return undefined;
  };
}

/** Only after the gate: a missing or malformed key is refused before the body is read or the database touched. */
async function requireIdempotencyKey(c: Context, next: Next) {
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
}

/** Mount at / before the general workspace router; reads need products.read and the create needs products.write, both on verified active membership. */
export function createProductRoutes({
  db,
  getSessionUser,
  findMembership,
  createProduct,
  adjustStock,
  createEnabled,
  stockAdjustEnabled,
  metadataEditEnabled = false,
}: Dependencies) {
  const read = requirePermission('products.read');
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/products`)
    .onError(respondToProductRequestError)
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .get('/', read, zValidator('query', catalogListQuerySchema, validate), async (c) => {
      const result = await readOrRefusal(() =>
        listProducts(db, readActor(c), c.req.valid('query'))
      );
      return 'page' in result ? c.json(result.page) : respondToCatalogRefusal(c, result.refusal);
    })
    .get(
      '/variants',
      read,
      zValidator('query', catalogVariantsQuerySchema, validate),
      async (c) => {
        const result = await readOrRefusal(() =>
          listVariants(db, readActor(c), c.req.valid('query'))
        );
        return 'page' in result ? c.json(result.page) : respondToCatalogRefusal(c, result.refusal);
      }
    )
    .get('/options', read, zValidator('query', catalogListQuerySchema, validate), async (c) => {
      const result = await readOrRefusal(() =>
        listOptionNames(db, readActor(c), c.req.valid('query'))
      );
      return 'page' in result ? c.json(result.page) : respondToCatalogRefusal(c, result.refusal);
    })
    .get(
      '/options/:optionNameId/values',
      read,
      zValidator('query', catalogListQuerySchema, validate),
      async (c) => {
        const nameId = z.uuid().safeParse(c.req.param('optionNameId'));
        if (!nameId.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        const result = await readOrRefusal(() =>
          listOptionValues(db, readActor(c), nameId.data, c.req.valid('query'))
        );
        return 'page' in result ? c.json(result.page) : respondToCatalogRefusal(c, result.refusal);
      }
    )
    .get('/:productId/metadata', read, async (c) => {
      const productId = z.uuid().safeParse(c.req.param('productId'));
      if (!productId.success)
        return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
      const result = await readOrRefusal(() =>
        readProductMetadata(db, readActor(c), productId.data)
      );
      if (result.refusal !== undefined) return respondToCatalogRefusal(c, result.refusal);
      if (!result.page) return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Product not found.');
      return c.json(result.page, 200);
    })
    .get(
      '/:productId/metadata/edit-readiness',
      read,
      zValidator('query', productMetadataReadinessQuerySchema, validate),
      async (c) => {
        const productId = z.uuid().safeParse(c.req.param('productId'));
        if (!productId.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        const result = await readOrRefusal(() =>
          readProductMetadataReadiness(
            db,
            readActor(c),
            productId.data,
            c.req.valid('query'),
            createEnabled && metadataEditEnabled
          )
        );
        if (result.refusal !== undefined) return respondToCatalogRefusal(c, result.refusal);
        if (!result.page) return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Product not found.');
        return c.json(result.page, 200);
      }
    )
    .patch(
      '/:productId/metadata',
      requirePermission('products.write'),
      refuseWhenDisabled(createEnabled && metadataEditEnabled, PRODUCT_MESSAGES.WRITES_DISABLED),
      requireJsonBody,
      zValidator('json', editProductMetadataInputSchema, validate),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        try {
          const result = await editProductMetadata(
            db,
            {
              actor: { workspaceId, memberId, userId: c.get('user').id },
              productId: c.req.param('productId'),
              input: c.req.valid('json'),
            },
            catalogWritePolicy
          );
          return c.json(result, 200);
        } catch (error) {
          if (!(error instanceof ProductMetadataEditError)) throw error;
          switch (error.kind) {
            case 'forbidden':
              return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, PRODUCT_MESSAGES.FORBIDDEN);
            case 'not_found':
              return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Product not found.');
            case 'validation_failed':
              return jsonError(
                c,
                422,
                API_ERROR_CODES.VALIDATION_FAILED,
                'Check the product details.',
                error.fields
              );
            case 'version_conflict':
              return c.json(
                {
                  error: {
                    code: 'product_version_conflict',
                    message: 'Product changed. Reload before editing.',
                  },
                },
                409
              );
          }
        }
      }
    )
    .post(
      '/',
      requirePermission('products.write'),
      refuseWhenDisabled(createEnabled, PRODUCT_MESSAGES.WRITES_DISABLED),
      requireIdempotencyKey,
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
    )
    .post(
      `/variants/:variantId/${STOCK_ADJUSTMENTS_SEGMENT}`,
      requirePermission('products.write'),
      refuseWhenDisabled(stockAdjustEnabled, PRODUCT_MESSAGES.STOCK_WRITES_DISABLED),
      requireIdempotencyKey,
      requireJsonBody,
      zValidator('json', adjustStockInputSchema, (result, c) => {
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
        // The workspace and member come from the verified membership; the variant is looked up only inside that workspace.
        const { workspaceId, memberId } = c.get('workspace');
        const { adjustment, variant, replayed } = await adjustStock({
          actor: { workspaceId, memberId, userId: c.get('user').id },
          variantId: c.req.param('variantId'),
          // The header was validated above, so it is present here.
          idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER)!,
          input: c.req.valid('json'),
        });
        return c.json({ adjustment, variant }, replayed ? 200 : 201);
      }
    );
}
