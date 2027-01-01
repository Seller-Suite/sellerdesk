import { z } from 'zod';

import { countCodePoints, CUSTOMER_DIRECTORY_NAME_MAX } from './customerDirectory';

/** A small private edit request, not a customer identity or contact update. */
export const CUSTOMER_PROFILE_EDIT_MAX_BODY_BYTES = 4096;
export const CUSTOMER_PROFILE_VERSION_CONFLICT = 'customer_version_conflict';

const profileText = z
  .string()
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), {
    message: 'Control characters are not allowed.',
  })
  .trim()
  .min(1);
const displayName = profileText.refine(
  (value) => countCodePoints(value) <= CUSTOMER_DIRECTORY_NAME_MAX,
  { message: 'Display name must be 1 to 120 characters.' }
);
const version = z.number().int().min(1).max(2_147_483_647);

export const customerProfileEditPathSchema = z.strictObject({
  workspaceId: z.uuid(),
  customerId: z.uuid(),
});

/** No identity or contact fields; clearing the location requires explicit null. */
export const customerProfileEditPatchSchema = z
  .strictObject({
    displayName: displayName.optional(),
    locationLabel: profileText.nullable().optional(),
  })
  .refine((value) => value.displayName !== undefined || value.locationLabel !== undefined, {
    message: 'Select at least one profile field.',
  });

export const customerProfileEditRequestSchema = z
  .strictObject({
    expectedMemberId: z.uuid(),
    expectedUserId: z.uuid(),
    expectedVersion: version,
    displayName: displayName.optional(),
    locationLabel: profileText.nullable().optional(),
  })
  .refine((value) => value.displayName !== undefined || value.locationLabel !== undefined, {
    message: 'Select at least one profile field.',
  });

export const customerProfileReadRequestSchema = z.strictObject({
  expectedMemberId: z.uuid(),
  expectedUserId: z.uuid(),
});

/** An authoritative private editing snapshot, with no phone, email or other identity fields. */
export const customerProfileEditSnapshotSchema = z.strictObject({
  workspaceId: z.uuid(),
  customerId: z.uuid(),
  memberId: z.uuid(),
  userId: z.uuid(),
  version,
  displayName: z
    .string()
    .refine(
      (value) =>
        countCodePoints(value) >= 1 && countCodePoints(value) <= CUSTOMER_DIRECTORY_NAME_MAX
    ),
  locationLabel: z.string().nullable(),
});

export type CustomerProfileEditPatch = z.input<typeof customerProfileEditPatchSchema>;
export type CustomerProfileEditRequest = z.infer<typeof customerProfileEditRequestSchema>;
export type CustomerProfileEditSnapshot = z.infer<typeof customerProfileEditSnapshotSchema>;
