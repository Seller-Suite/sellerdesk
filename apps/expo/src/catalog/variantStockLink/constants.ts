/** Visible wording for the variant stock-history link; the accessible name adds the variant. */
export const VARIANT_STOCK_LINK_LABELS = {
  open: 'View stock history',
  context: 'Stock history for',
  defaultVariant: 'Default variant',
} as const;

/** Permission the stock-movement route requires; the link is hidden without it. */
export const VARIANT_STOCK_LINK_PERMISSION = 'products.read';

/** The shared Products mount is held until current actor and native connectivity are verified. */
export const VARIANT_STOCK_LINK_ENABLED: boolean = false;

/** Wording for a settled capability-read failure that is not an access refusal. */
export const VARIANT_STOCK_LINK_CAPABILITY_LABELS = {
  error: 'Could not verify access to stock history.',
  retry: 'Try again',
} as const;
