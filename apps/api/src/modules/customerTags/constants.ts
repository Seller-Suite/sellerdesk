import type { Permission } from '@repo/contracts';

export const TAG_READ_PERMISSION: Permission = 'inbox.read';
export const TAG_WRITE_PERMISSION: Permission = 'customers.write';
export const TAG_MAX_BODY_BYTES = 4096;
export const TAG_MESSAGES = {
  unavailable: 'Customer tags are unavailable.',
  forbidden: 'You do not have permission to manage these tags.',
  invalid: 'Check the tag details and try again.',
  conflict: 'Customer details changed. Reload the tags before trying again.',
  disabled: 'Customer tag changes are not available.',
} as const;
