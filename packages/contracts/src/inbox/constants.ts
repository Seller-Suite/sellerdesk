export const INBOX_CHANNEL_TYPES = ['whatsapp', 'instagram'] as const;
export const CHANNEL_STATES = [
  'connecting',
  'connected',
  'reauthorization_required',
  'disconnected',
  'error',
] as const;
export const TEMPLATE_STATES = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED'] as const;
export const PROFILE_STATES = ['unknown', 'resolved', 'unavailable'] as const;
export const LINK_METHODS = ['explicit', 'reliable_identifier'] as const;
export const ALIAS_KINDS = ['bsuid', 'parent_bsuid'] as const;
export const CONVERSATION_STATES = ['open', 'pending', 'snoozed', 'resolved'] as const;
export const CONVERSATION_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export const ACTION_REASONS = ['customer_waiting', 'manual'] as const;
export const MESSAGE_KINDS = [
  'text',
  'media',
  'template',
  'location',
  'contact_card',
  'unsupported',
] as const;
export const MESSAGE_DIRECTIONS = ['incoming', 'outgoing'] as const;
export const MESSAGE_ORIGINS = ['customer', 'seller', 'native_echo'] as const;
export const DELIVERY_STATES = ['pending', 'sent', 'delivered', 'read', 'failed'] as const;
export const ATTACHMENT_KINDS = [
  'image',
  'video',
  'audio',
  'file',
  'location',
  'contact',
  'sticker',
  'story',
  'share',
  'unsupported',
] as const;
export const COPY_STATES = ['pending', 'copied', 'failed', 'expired'] as const;
export const WEBHOOK_KINDS = ['inbound_message', 'echo_message', 'message_status'] as const;
export const RECEIPT_STATES = ['pending', 'processing', 'done', 'failed', 'dead'] as const;
export const SEND_KINDS = ['text', 'media', 'template'] as const;
export const OUTBOX_STATES = ['pending', 'sending', 'sent', 'failed', 'abandoned'] as const;
export const SEND_FAILURE_CODES = [
  'provider_rejected',
  'provider_unavailable',
  'channel_disconnected',
  'rate_limited',
  'unknown_outcome',
  'validation_failed',
  'window_expired',
  'template_not_approved',
] as const;
export type SendFailureCode = (typeof SEND_FAILURE_CODES)[number];
/** Longest outbound text body (matches the message content check). */
export const OUTBOUND_TEXT_MAX_LENGTH = 10_000;
export const RETURN_TARGETS = ['web', 'native'] as const;
export const CONNECT_STATES = [
  'open',
  'calling_provider',
  'unknown',
  'completed',
  'failed',
  'cancelled',
  'expired',
] as const;
export const UPLOAD_STATES = ['pending', 'validated', 'rejected', 'consumed'] as const;
export const ERASURE_KINDS = ['customer', 'workspace'] as const;
export const ERASURE_STATES = ['requested', 'in_progress', 'completed', 'failed'] as const;

/** Default and largest page the Inbox list route serves (docs/unified-inbox/02 §2.9). */
export const INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT = 30;
export const INBOX_CONVERSATION_PAGE_MAX_LIMIT = 100;
/** Shortest and longest conversation search the client sends (docs/unified-inbox/02 §2.10). */
export const INBOX_SEARCH_MIN_LENGTH = 3;
export const INBOX_SEARCH_MAX_LENGTH = 100;
/** Longest list cursor the route accepts. */
export const INBOX_CURSOR_MAX_LENGTH = 256;
/** Largest search request body the private search route reads, in bytes (a 100-character term, a cursor and dates fit well within it). */
export const INBOX_SEARCH_BODY_MAX_BYTES = 2048;
