import { createHash } from 'node:crypto';

import {
  IDEMPOTENCY_KEY_HEADER,
  type CatalogVariantDetails,
  IDEMPOTENCY_KEY_PATTERN,
  isWorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import {
  workspaceMembers,
  workspaces,
  type productVariants,
  type products,
  type stockMovements,
} from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import {
  PG_UNIQUE_VIOLATION,
  PRODUCT_CREATE_HASH_OPERATION,
  PRODUCT_MESSAGES,
  SKU_UNIQUE_INDEX,
  STOCK_ADJUST_HASH_OPERATION,
} from './constants';
import { ProductRequestError } from './errors';
import {
  labelForVariant,
  salePriceForVariant,
  sortedOptionInputs,
  type AdjustStockInput,
  type CreateProductInput,
} from './schema';
import type {
  CatalogWritePolicy,
  CreateProductRequest,
  PublicAdjustedVariant,
  PublicProduct,
  PublicProductVariant,
  PublicStockAdjustment,
  Tx,
} from './types';

const uuidSchema = z.uuid();

/** Reports whether a value is a well-formed UUID, so a malformed actor id is refused before any query. */
export function isUuid(value: unknown): value is string {
  return uuidSchema.safeParse(value).success;
}

/**
 * Confirms, inside the open transaction, that the actor is an active member of an active workspace and
 * that the policy lets their stored role write the catalog. Returns the workspace currency.
 * The member row stays share-locked, so a concurrent removal waits for this write to finish.
 */
export async function authorizeActor(
  tx: Tx,
  request: Pick<CreateProductRequest, 'actor'>,
  canWriteCatalog: CatalogWritePolicy
): Promise<string> {
  const { workspaceId, memberId, userId } = request.actor;
  if (!isUuid(workspaceId) || !isUuid(memberId) || !isUuid(userId)) {
    throw new ProductRequestError('forbidden');
  }
  const [member] = await tx
    .select({ role: workspaceMembers.role, currency: workspaces.currency })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share', { of: workspaceMembers });
  if (!member || !isWorkspaceRole(member.role) || !canWriteCatalog(member.role)) {
    throw new ProductRequestError('forbidden');
  }
  return member.currency;
}

/** Refuses a key that is not 1 to 128 printable ASCII characters, whichever caller reached the service. */
export function assertIdempotencyKey(idempotencyKey: string): void {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new ProductRequestError('validation_failed', {
      [IDEMPOTENCY_KEY_HEADER]: PRODUCT_MESSAGES.IDEMPOTENCY_KEY_REQUIRED,
    });
  }
}

/** Reads a Postgres error's code and constraint name, looking through Drizzle's wrapper error. */
function readPgError(error: unknown): { code?: unknown; constraint?: unknown } {
  const wrapped = (error as { cause?: unknown } | null)?.cause ?? error;
  const source = wrapped as { code?: unknown; constraint_name?: unknown } | null;
  return { code: source?.code, constraint: source?.constraint_name };
}

/** Reports whether an error is the per-workspace SKU unique index being violated. */
export function isSkuConflict(error: unknown): boolean {
  const { code, constraint } = readPgError(error);
  return code === PG_UNIQUE_VIOLATION && constraint === SKU_UNIQUE_INDEX;
}

/** Builds one public variant from a stored row by allowlist, so cost and tenant columns cannot leak. */
function toPublicVariant(variant: typeof productVariants.$inferSelect): PublicProductVariant {
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    label: variant.label,
    salePriceMinor: variant.salePriceMinor,
    taxBasisPoints: variant.taxBasisPoints,
    status: variant.status,
    stock: {
      onHand: variant.onHand,
      reserved: variant.reserved,
      available: variant.onHand - variant.reserved,
    },
    version: variant.version,
    createdAt: variant.createdAt.toISOString(),
    updatedAt: variant.updatedAt.toISOString(),
  };
}

/** Builds the public product from stored rows by allowlist; the workspace id and cost prices are left out. */
export function toPublicProduct(
  product: typeof products.$inferSelect,
  variants: (typeof productVariants.$inferSelect)[],
  currency: string,
  details: ReadonlyMap<string, CatalogVariantDetails> = new Map()
): PublicProduct {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    category: product.category,
    status: product.status,
    currency,
    version: product.version,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
    variants: variants.map((variant) => ({
      ...toPublicVariant(variant),
      ...(details.has(variant.id) ? { details: details.get(variant.id)! } : {}),
    })),
  };
}

/**
 * Hashes the validated request with the workspace and acting member, so only the same member can replay
 * a key. Fields are written in a fixed order with absent values as null, and variants keep request order,
 * so equal requests give equal hashes however the JSON was keyed.
 */
export function hashProductRequest(
  workspaceId: string,
  memberId: string,
  input: CreateProductInput
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        PRODUCT_CREATE_HASH_OPERATION,
        workspaceId.toLowerCase(),
        memberId.toLowerCase(),
        input.name,
        input.description ?? null,
        input.category ?? null,
        input.variants.map((variant) => [
          labelForVariant(variant) ?? null,
          variant.sku ?? null,
          salePriceForVariant(variant),
          variant.purchasePriceMinor ?? null,
          variant.taxBasisPoints,
          // No suffix for historical bodies: durable pre-upgrade request hashes must remain exact.
          ...(variant.regularPriceMinor !== undefined || variant.options !== undefined
            ? [
                'catalog-v1',
                variant.regularPriceMinor ?? null,
                variant.discount
                  ? variant.discount.kind === 'flat'
                    ? ['flat', variant.discount.amountMinor]
                    : ['percent', variant.discount.basisPoints]
                  : null,
                sortedOptionInputs(variant).map((option) => [option.name, option.value]),
              ]
            : []),
        ]),
      ])
    )
    .digest('hex');
}

/**
 * Hashes the validated stock adjustment with the workspace, acting member and variant, so only the same
 * member can replay a key and only for the same variant, quantity and reason.
 */
export function hashStockAdjustmentRequest(
  workspaceId: string,
  memberId: string,
  variantId: string,
  input: AdjustStockInput
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        STOCK_ADJUST_HASH_OPERATION,
        workspaceId.toLowerCase(),
        memberId.toLowerCase(),
        variantId.toLowerCase(),
        input.quantity,
        input.reason,
      ])
    )
    .digest('hex');
}

/** Builds the public adjustment from a stored movement by allowlist; the member and workspace are left out. */
export function toPublicStockAdjustment(
  movement: typeof stockMovements.$inferSelect
): PublicStockAdjustment {
  return {
    id: movement.id,
    variantId: movement.variantId,
    quantity: movement.quantity,
    // An adjustment always carries a reason (stock_movements_rule_2).
    reason: movement.reason!,
    createdAt: movement.createdAt.toISOString(),
  };
}

/** Builds the public variant after an adjustment from a stored row by allowlist; prices and cost are left out. */
export function toPublicAdjustedVariant(
  variant: typeof productVariants.$inferSelect
): PublicAdjustedVariant {
  const { id, productId, sku, label, status, stock, version, updatedAt } = toPublicVariant(variant);
  return { id, productId, sku, label, status, stock, version, updatedAt };
}

/**
 * Puts stored variants back in the order the request listed them. Variants have no stored position, but a
 * product with several variants needs a distinct label for each, so the label identifies the request slot.
 */
export function orderVariantsLikeRequest(
  rows: (typeof productVariants.$inferSelect)[],
  input: CreateProductInput
): (typeof productVariants.$inferSelect)[] {
  const slotByLabel = new Map(
    input.variants.map((variant, index) => [(labelForVariant(variant) ?? '').toLowerCase(), index])
  );
  const slotOf = (row: typeof productVariants.$inferSelect) =>
    slotByLabel.get((row.label ?? '').toLowerCase()) ?? slotByLabel.size;
  return [...rows].sort((first, second) => slotOf(first) - slotOf(second));
}
