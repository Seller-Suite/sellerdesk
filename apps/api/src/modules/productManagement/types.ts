import type { CatalogVariantDetails, WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';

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

/** A new variant as returned to the client. Cost price, workspace id and internals are never included. */
export type PublicProductVariant = {
  id: string;
  productId: string;
  sku: string | null;
  label: string | null;
  salePriceMinor: number;
  details?: CatalogVariantDetails;
  taxBasisPoints: number;
  status: 'active' | 'archived';
  stock: { onHand: number; reserved: number; available: number };
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type PublicProduct = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  status: 'active' | 'archived';
  /** The workspace's validated currency; every minor-unit price on the product is in it. */
  currency: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  variants: PublicProductVariant[];
};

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

/** The recorded adjustment as returned to the client; no member, workspace or customer data. */
export type PublicStockAdjustment = {
  id: string;
  variantId: string;
  /** Signed: positive adds stock on hand, negative removes it. */
  quantity: number;
  reason: string;
  createdAt: string;
};

/** The variant's stock after the adjustment (or, for a replay, as it is now). */
export type PublicAdjustedVariant = Pick<
  PublicProductVariant,
  'id' | 'productId' | 'sku' | 'label' | 'status' | 'stock' | 'version' | 'updatedAt'
>;

/** `replayed` is true when the key had already recorded this adjustment and nothing new was written. */
export type AdjustStockResult = {
  adjustment: PublicStockAdjustment;
  variant: PublicAdjustedVariant;
  replayed: boolean;
};

/** Adjusts one variant's stock for a verified actor; the route injects it so it never touches the database itself. */
export type StockAdjuster = (request: AdjustStockRequest) => Promise<AdjustStockResult>;

/** Creates one product for a verified actor; the route injects it so it never touches the database itself. */
export type ProductCreator = (request: CreateProductRequest) => Promise<CreateProductResult>;
