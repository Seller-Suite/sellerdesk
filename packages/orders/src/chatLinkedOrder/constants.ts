import type { Permission } from '@repo/contracts';

// Same grant the manual order host requires before it renders any editor.
export const CHAT_ORDER_REQUIRED_PERMISSIONS: readonly Permission[] = [
  'orders.create',
  'orders.read',
  'inbox.read',
  'products.read',
];

// Every reason a chat-linked launch or link attachment is refused. None carries customer data.
export const CHAT_ORDER_REFUSALS = {
  ACTOR_NOT_READY: 'actor_not_ready',
  PERMISSION_MISSING: 'permission_missing',
  WRITE_UNAVAILABLE: 'write_unavailable',
  CURRENCY_UNAVAILABLE: 'currency_unavailable',
  LOAD_SCOPE_MISMATCH: 'load_scope_mismatch',
  LOAD_ABORTED: 'load_aborted',
  DETAIL_INVALID: 'detail_invalid',
  CONVERSATION_MISMATCH: 'conversation_mismatch',
  CUSTOMER_NOT_LINKED: 'customer_not_linked',
  CUSTOMER_INVALID: 'customer_invalid',
  STALE_LAUNCH: 'stale_launch',
  REVIEW_REQUIRED: 'review_required',
  REVIEW_MISMATCH: 'review_mismatch',
  CURRENCY_MISMATCH: 'currency_mismatch',
  CUSTOMER_MISMATCH: 'customer_mismatch',
  INPUT_INVALID: 'input_invalid',
} as const;

// UUID sentinels that never identify a saved customer or conversation.
export const PLACEHOLDER_IDS: readonly string[] = [
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
];

// Canonical 8-4-4-4-12 hex form, any case; matches how ids are compared after lowercasing.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
