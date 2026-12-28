import type { WorkspaceRole } from '@repo/contracts';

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

export type CreateProductResult = { product: PublicProduct };

/** Creates one product for a verified actor; the route injects it so it never touches the database itself. */
export type ProductCreator = (request: CreateProductRequest) => Promise<CreateProductResult>;
