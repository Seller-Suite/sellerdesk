export {
  createProductInputSchema,
  createVariantInputSchema,
  labelForVariant,
  salePriceForVariant,
  sortedOptionInputs,
  type CreateProductInput,
  type CreateVariantInput,
} from '@repo/contracts';

/** Stock adjustment input is shared verbatim with the typed client. */
export { adjustStockInputSchema, type AdjustStockInput } from '@repo/contracts';
