import { randomUUID } from 'node:crypto';

import { OrderDomainError, resolveOrderCurrency } from '@repo/contracts';
import { productCreateRequests, productVariants, products, type Database } from '@repo/database';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { toFieldMessages } from '../../middleware/utils';
import { PRODUCT_CREATE_LOCK_NAMESPACE, PRODUCT_MESSAGES } from './constants';
import { ProductRequestError } from './errors';
import {
  createProductInputSchema,
  labelForVariant,
  salePriceForVariant,
  type CreateProductInput,
} from './schema';
import type { CatalogWritePolicy, CreateProductRequest, CreateProductResult, Tx } from './types';
import {
  assertIdempotencyKey,
  authorizeActor,
  hashProductRequest,
  isSkuConflict,
  orderVariantsLikeRequest,
  toPublicProduct,
} from './utils';

import { readVariantDetails, writeVariantDetails } from './variantDetails';

type Reader = Database | Tx;

/** Maps each requested SKU already used in the workspace to the variant field that asked for it. */
async function findTakenSkuFields(
  reader: Reader,
  workspaceId: string,
  input: CreateProductInput
): Promise<Record<string, string>> {
  const requested = input.variants.flatMap((variant) => (variant.sku ? [variant.sku] : []));
  if (requested.length === 0) {
    return {};
  }
  const rows = await reader
    .select({ sku: productVariants.sku })
    .from(productVariants)
    .where(
      and(eq(productVariants.workspaceId, workspaceId), inArray(productVariants.sku, requested))
    );
  const taken = new Set(rows.map((row) => row.sku));
  const fields: Record<string, string> = {};
  input.variants.forEach((variant, index) => {
    if (variant.sku && taken.has(variant.sku)) {
      fields[`variants.${index}.sku`] = PRODUCT_MESSAGES.SKU_CONFLICT;
    }
  });
  return fields;
}

/** Parses the untrusted body with the strict schema; any failure is a field-level validation error. */
function parseInput(input: unknown): CreateProductInput {
  const result = createProductInputSchema.safeParse(input);
  if (!result.success) {
    throw new ProductRequestError('validation_failed', toFieldMessages(result.error.issues));
  }
  return result.data;
}

/**
 * Returns the product this key already created, or null. The same key with another request, member or
 * body is an idempotency conflict. Nothing is written, so a replay adds no product, variant or stock row.
 */
async function findReplay(
  tx: Tx,
  workspaceId: string,
  idempotencyKey: string,
  requestHash: string,
  input: CreateProductInput,
  currency: string
): Promise<CreateProductResult | null> {
  const [record] = await tx
    .select({
      requestHash: productCreateRequests.requestHash,
      productId: productCreateRequests.productId,
    })
    .from(productCreateRequests)
    .where(
      and(
        eq(productCreateRequests.workspaceId, workspaceId),
        eq(productCreateRequests.idempotencyKey, idempotencyKey)
      )
    );
  if (!record) {
    return null;
  }
  if (record.requestHash !== requestHash) {
    throw new ProductRequestError('idempotency_conflict');
  }
  const [product] = await tx
    .select()
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), eq(products.id, record.productId)));
  const variants = await tx
    .select()
    .from(productVariants)
    .where(
      and(
        eq(productVariants.workspaceId, workspaceId),
        eq(productVariants.productId, record.productId)
      )
    );
  return {
    product: toPublicProduct(
      product!,
      orderVariantsLikeRequest(variants, input),
      currency,
      await readVariantDetails(
        tx,
        workspaceId,
        variants.map((row) => row.id)
      )
    ),
    replayed: true,
  };
}

/**
 * Writes the product, its variants and the durable key record inside the open transaction; any throw rolls
 * all of it back. Order: member lock, key lock, replay lookup, SKU check, writes.
 */
async function createInTransaction(
  tx: Tx,
  request: CreateProductRequest,
  canWriteCatalog: CatalogWritePolicy
): Promise<CreateProductResult> {
  const workspaceCurrency = await authorizeActor(tx, request, canWriteCatalog);
  const { workspaceId, memberId } = request.actor;
  const { idempotencyKey } = request;
  assertIdempotencyKey(idempotencyKey);
  const input = parseInput(request.input);
  let currency: string;
  try {
    currency = resolveOrderCurrency(workspaceCurrency);
  } catch (error) {
    if (error instanceof OrderDomainError) {
      throw new ProductRequestError('validation_failed', { currency: error.message });
    }
    throw error;
  }

  // Postgres matches a uuid in any case, so the lock lowercases the workspace id; the key stays exact.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${PRODUCT_CREATE_LOCK_NAMESPACE}:${workspaceId.toLowerCase()}:${idempotencyKey}`}, 0))`
  );
  const requestHash = hashProductRequest(workspaceId, memberId, input);
  const replay = await findReplay(tx, workspaceId, idempotencyKey, requestHash, input, currency);
  if (replay) {
    return replay;
  }

  const takenFields = await findTakenSkuFields(tx, workspaceId, input);
  if (Object.keys(takenFields).length > 0) {
    throw new ProductRequestError('sku_conflict', takenFields);
  }

  const [product] = await tx
    .insert(products)
    .values({
      workspaceId,
      name: input.name,
      description: input.description ?? null,
      category: input.category ?? null,
    })
    .returning();
  // Variant ids are generated here so the response keeps the request order without relying on row order.
  const variantRows = input.variants.map((variant) => ({
    id: randomUUID(),
    workspaceId,
    productId: product!.id,
    sku: variant.sku ?? null,
    label: labelForVariant(variant) ?? null,
    salePriceMinor: salePriceForVariant(variant),
    purchasePriceMinor: variant.purchasePriceMinor ?? null,
    taxBasisPoints: variant.taxBasisPoints,
    status: 'active' as const,
    // New variants hold no stock; any opening stock arrives later through the stock ledger.
    onHand: 0,
    reserved: 0,
  }));
  const inserted = await tx.insert(productVariants).values(variantRows).returning();
  const details = await writeVariantDetails(
    tx,
    workspaceId,
    product!.id,
    variantRows.map((row) => row.id),
    input
  );
  const byId = new Map(inserted.map((row) => [row.id, row]));
  const ordered = variantRows.map((row) => byId.get(row.id)!);
  await tx
    .insert(productCreateRequests)
    .values({ workspaceId, idempotencyKey, requestHash, productId: product!.id });
  return { product: toPublicProduct(product!, ordered, currency, details), replayed: false };
}

/**
 * Creates one product and all of its variants in a single transaction, for an actor whose active
 * membership and stored role the database confirms and the injected policy allows. The workspace and
 * currency come from that membership, never from the body; stock starts at zero. The idempotency key is
 * recorded with the product in the same transaction: a retry of the same request returns that product with
 * `replayed` set, and the same key with another request or member is an `idempotency_conflict`. A SKU
 * already used in the workspace, including one claimed by a concurrent request, is a `sku_conflict` and
 * nothing is saved.
 */
export async function createProduct(
  db: Database,
  request: CreateProductRequest,
  canWriteCatalog: CatalogWritePolicy
): Promise<CreateProductResult> {
  try {
    return await db.transaction((tx) => createInTransaction(tx, request, canWriteCatalog));
  } catch (error) {
    if (!isSkuConflict(error)) {
      throw error;
    }
    // A concurrent create won the unique index after our pre-check; the rollback has already happened,
    // and the body was valid or the insert would never have run, so parsing it again cannot fail.
    const fields = await findTakenSkuFields(
      db,
      request.actor.workspaceId,
      parseInput(request.input)
    );
    throw new ProductRequestError(
      'sku_conflict',
      Object.keys(fields).length > 0 ? fields : { variants: PRODUCT_MESSAGES.SKU_CONFLICT }
    );
  }
}
