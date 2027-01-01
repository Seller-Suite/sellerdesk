import type {
  AdjustStockResponse,
  Permission,
  CreatedProduct,
  CreatedProductVariant,
  WorkspaceRole,
} from '@repo/contracts';
import type { Database } from '@repo/database';

import type { LegacyOperationKeyMode } from '../operationRecovery/admission';

/** One open database transaction, as a service receives it inside `db.transaction`. */
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The acting member as the route resolved it; the service re-verifies all three against the database. */
export type CatalogWriteActor = {
  workspaceId: string;
  memberId: string;
  userId: string;
};

/** Decides whether a role may write the catalog; a caller must pass one, there is no default. */
export type CatalogWritePolicy = (role: WorkspaceRole) => boolean;

export type CreateProductRequest = {
  actor: CatalogWriteActor;
  /** The caller's Idempotency-Key; the service re-checks its format and scopes it to the workspace. */
  idempotencyKey: string;
  /** The untrusted body; the service validates it itself. */
  input: unknown;
};

/**
 * `recovery: 'required'` is the recovery-mode switch: the bare idempotency-key writer refuses every call
 * and only the receipt-registered writer may create. Legacy admission is a separate trusted
 * server-only staging option and remains disabled by default.
 */
export type CreateProductOptions = {
  recovery?: 'required';
  legacyKeyMode?: LegacyOperationKeyMode;
};

/** The acting member plus the permissions the route resolved from the current session. */
export type RegisteredProductActor = CatalogWriteActor & { permissions: readonly Permission[] };

/** A registered create carries no key of its own: the recovery operation id is the idempotency key. */
export type RegisteredProductRequest = {
  actor: RegisteredProductActor;
  /** The untrusted body; the service validates it itself. */
  input: unknown;
  /** The untrusted pair from the device: only its operation id and fingerprint. */
  token: unknown;
};

/** Public catalog records are shared with the typed client; cost and tenant fields are absent. */
export type PublicProductVariant = CreatedProductVariant;
export type PublicProduct = CreatedProduct;

/** `replayed` is true when the key had already created this product and nothing new was written. */
export type CreateProductResult = { product: PublicProduct; replayed: boolean };

export type AdjustStockRequest = {
  actor: CatalogWriteActor;
  /** The variant from the route path; the service finds it only inside the actor's workspace. */
  variantId: string;
  /** The caller's Idempotency-Key; the service re-checks its format and scopes it to the workspace. */
  idempotencyKey: string;
  /** The untrusted body; the service validates it itself. */
  input: unknown;
};

/** The public stock adjustment and variant are shared with the typed client. */
export type { PublicStockAdjustment, PublicAdjustedVariant } from '@repo/contracts';

/** A replay returns the original adjustment and the current variant, without another write. */
export type AdjustStockResult = AdjustStockResponse & { replayed: boolean };

/** Adjusts one variant's stock for a verified actor; the route injects it so it never touches the database itself. */
export type StockAdjuster = (request: AdjustStockRequest) => Promise<AdjustStockResult>;

/** Creates one product for a verified actor; the route injects it so it never touches the database itself. */
export type ProductCreator = (request: CreateProductRequest) => Promise<CreateProductResult>;

/** Creates one product only through its registered recovery receipt; the route injects it in recovery mode. */
export type RegisteredProductCreator = (
  request: RegisteredProductRequest
) => Promise<CreateProductResult>;
