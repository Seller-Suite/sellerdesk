import type { Permission } from '@repo/contracts';

export const READ_PERMISSION: Permission = 'inbox.read';
export const READ_TRANSACTION = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;
export const MAX_READ_BODY_BYTES = 512;
export const MESSAGES = {
  forbidden: 'You cannot read customer notes in this workspace.',
  notFound: 'Customer not found.',
  invalid: 'Invalid customer notes request.',
} as const;
