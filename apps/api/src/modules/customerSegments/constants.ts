import { CUSTOMER_DIRECTORY_READ_PERMISSION } from '../customers/constants';

/**
 * Segmentation reads reuse the directory's existing customer-visibility permission (`inbox.read`: "customer
 * panel", which shows tags, docs/unified-inbox/08). No segmentation-specific permission exists or is invented.
 */
export const CUSTOMER_SEGMENT_READ_PERMISSION = CUSTOMER_DIRECTORY_READ_PERMISSION;

/** A search body is at most a few hundred characters, but a client may escape every character as \uXXXX. */
export const CUSTOMER_SEGMENT_MAX_BODY_BYTES = 4096;

/** Every segmentation read is repeatable-read and read-only, so the count and the page share one snapshot. */
export const CUSTOMER_SEGMENT_READ_TRANSACTION = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;

export const CUSTOMER_SEGMENT_MESSAGE = {
  invalid: 'Choose an existing tag and enter a valid customer name or phone fragment to search.',
  forbidden: 'You cannot do that in this workspace.',
  tooLarge: 'That request is too large.',
  tagNotFound: 'Tag not found.',
} as const;
