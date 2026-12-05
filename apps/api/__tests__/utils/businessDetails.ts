import { DEFAULT_BUSINESS_CATEGORY } from '@repo/contracts';

/** The required business details of a create request, for tests that only care about the workspace itself. */
export const BUSINESS_DETAILS = {
  category: DEFAULT_BUSINESS_CATEGORY,
  country: 'IN',
  currency: 'INR',
} as const;
