export { createProduct } from './createProduct';
export { ProductRequestError, type ProductRequestErrorKind } from './errors';
export { denyCatalogWrites, catalogWritePolicy } from './policy';
export { createProductInputSchema, type CreateProductInput } from './schema';
export type {
  CatalogWriteActor,
  CatalogWritePolicy,
  CreateProductRequest,
  CreateProductResult,
  ProductCreator,
  PublicProduct,
  PublicProductVariant,
} from './types';
