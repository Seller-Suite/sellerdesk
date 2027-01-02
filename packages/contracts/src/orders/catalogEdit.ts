import { z } from 'zod';

import { catalogProductSchema } from './catalog';
import { createProductInputSchema } from './catalogCreate';
import {
  PRODUCT_CATEGORY_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
} from './constants';

/** PostgreSQL's signed integer allows one increment from this version. */
export const PRODUCT_EDIT_MAX_EXPECTED_VERSION = 2_147_483_646;
export const PRODUCT_METADATA_LIMITS = {
  name: PRODUCT_NAME_MAX_LENGTH,
  description: PRODUCT_DESCRIPTION_MAX_LENGTH,
  category: PRODUCT_CATEGORY_MAX_LENGTH,
} as const;

/** Full metadata replacement: null clears optional values; omission and extra fields are rejected. */
export const editProductMetadataInputSchema = z.strictObject({
  expectedMemberId: z.uuid(),
  expectedUserId: z.uuid(),
  expectedVersion: z.int().min(1).max(PRODUCT_EDIT_MAX_EXPECTED_VERSION),
  name: createProductInputSchema.shape.name,
  description: createProductInputSchema.shape.description.unwrap().nullable(),
  category: createProductInputSchema.shape.category.unwrap().nullable(),
});

export const editProductMetadataPathSchema = z.strictObject({
  workspaceId: z.uuid(),
  productId: z.uuid(),
});

export const editProductMetadataActorSchema = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.uuid(),
  userId: z.uuid(),
});
export const editProductMetadataScopeSchema = editProductMetadataPathSchema.extend({
  memberId: z.uuid(),
  userId: z.uuid(),
});
export const editProductMetadataResponseSchema = z.strictObject({
  actor: editProductMetadataActorSchema,
  product: catalogProductSchema,
});

export type EditProductMetadataInput = z.infer<typeof editProductMetadataInputSchema>;
export type EditProductMetadataScope = z.infer<typeof editProductMetadataScopeSchema>;
export type EditProductMetadataResponse = z.infer<typeof editProductMetadataResponseSchema>;

/** Dedicated metadata readiness uses the same narrow actor and product projection as CAS. */
export const productMetadataReadinessQuerySchema = z.strictObject({
  expectedMemberId: z.uuid(),
  expectedUserId: z.uuid(),
});
export const productMetadataReadinessResponseSchema = editProductMetadataResponseSchema.extend({
  canEditMetadata: z.boolean(),
});
export type ProductMetadataReadiness = z.infer<typeof productMetadataReadinessResponseSchema>;
