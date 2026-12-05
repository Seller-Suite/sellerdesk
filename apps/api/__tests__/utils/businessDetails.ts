import { BusinessCategory } from '@repo/contracts';

/** The required business details of a create request, for tests that only care about the workspace itself. */
export const BUSINESS_DETAILS = {
  category: BusinessCategory.OTHER,
  country: 'IN',
  currency: 'INR',
} as const;
