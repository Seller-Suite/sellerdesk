import { z } from 'zod';

import {
  CUSTOMER_DIRECTORY_TAG_MAX,
  CUSTOMER_DIRECTORY_TAGS_LIMIT,
  countCodePoints,
} from './customerDirectory';

/** Existing schema/docs: tags.name_key is NFKC, lower case; preserve the seller's display spelling. */
export function canonicalCustomerTagName(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}
const tagDisplayNameSchema = z
  .string()
  .refine(
    (name) =>
      countCodePoints(name) >= 1 &&
      countCodePoints(name) <= CUSTOMER_DIRECTORY_TAG_MAX &&
      !/[\u0000-\u001f\u007f]/u.test(name),
    'Enter a tag name of 1 to 40 characters, without control characters.'
  );
const tagNameSchema = z
  .string()
  .refine((name) => !/[\u0000-\u001f\u007f]/u.test(name), 'Control characters are not allowed.')
  .trim()
  .pipe(tagDisplayNameSchema);
const actorSchema = z.strictObject({ workspaceId: z.uuid(), memberId: z.uuid(), userId: z.uuid() });
const versionSchema = z.int().min(1).max(2147483647);
const writeVersionSchema = versionSchema.max(2147483646);
export const customerTagIdSchema = z.uuid();
export const CUSTOMER_TAG_PAGE_SIZE = CUSTOMER_DIRECTORY_TAGS_LIMIT;
export const CUSTOMER_TAG_MEMBER_HEADER = 'X-Expected-Member-Id';
export const CUSTOMER_TAG_USER_HEADER = 'X-Expected-User-Id';
export const CUSTOMER_TAG_VERSION_CONFLICT = 'customer_version_conflict';
export const customerTagClaimSchema = z.strictObject({
  expectedMemberId: z.uuid(),
  expectedUserId: z.uuid(),
});
export const customerTagPageQuerySchema = z.strictObject({
  cursor: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export const customerTagSchema = z.strictObject({ id: z.uuid(), name: tagDisplayNameSchema });
export const customerTagSelectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('existing'), tagId: z.uuid() }),
  z.strictObject({ kind: z.literal('name'), name: tagNameSchema }),
]);
export const addCustomerTagInputSchema = z.strictObject({
  expectedCustomerVersion: writeVersionSchema,
  tag: customerTagSelectionSchema,
});
export const removeCustomerTagInputSchema = z.strictObject({
  expectedCustomerVersion: writeVersionSchema,
});
export const workspaceTagPageSchema = z.strictObject({
  actor: actorSchema,
  items: z.array(customerTagSchema).max(CUSTOMER_TAG_PAGE_SIZE),
  nextCursor: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .nullable(),
});
export const customerTagPageSchema = workspaceTagPageSchema.extend({
  customerId: z.uuid(),
  customerVersion: versionSchema,
});
export const customerTagMutationSchema = z.strictObject({
  actor: actorSchema,
  customerId: z.uuid(),
  customerVersion: versionSchema,
  tag: customerTagSchema,
  state: z.enum(['linked', 'unlinked']),
  /** No-op means the state was already present now, never a receipt for a past uncertain request. */
  changed: z.boolean(),
});
export type CustomerTagActor = z.infer<typeof actorSchema>;
export type CustomerTag = z.infer<typeof customerTagSchema>;
export type CustomerTagSelection = z.infer<typeof customerTagSelectionSchema>;
export type AddCustomerTagInput = z.infer<typeof addCustomerTagInputSchema>;
export type RemoveCustomerTagInput = z.infer<typeof removeCustomerTagInputSchema>;
export type WorkspaceTagPage = z.infer<typeof workspaceTagPageSchema>;
export type CustomerTagPage = z.infer<typeof customerTagPageSchema>;
export type CustomerTagMutation = z.infer<typeof customerTagMutationSchema>;
