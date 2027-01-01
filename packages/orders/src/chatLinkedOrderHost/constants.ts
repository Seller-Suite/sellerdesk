// Hard-false: nothing mounts or wires the chat-linked host session until durable unknown-outcome
// recovery exists (docs/order-management/manualOrderCreateRecoveryBlocker.md). While false the
// session refuses every launch before it reads or asks anything.
export const CHAT_LINKED_ORDER_HOST_ENABLED: boolean = false;

// Refusals raised by this host composition. None carries customer, conversation or payload data.
export const CHAT_HOST_REFUSALS = {
  DISABLED: 'host_disabled',
  INTENT_INVALID: 'intent_invalid',
  INTENT_USED: 'intent_used',
  CONVERSATION_INVALID: 'conversation_invalid',
  OPENING_NOT_UNIQUE: 'opening_not_unique',
  RECOVERY_UNAVAILABLE: 'recovery_unavailable',
  RECOVERY_PENDING: 'recovery_pending',
  ACTOR_UNAVAILABLE: 'actor_unavailable',
  READ_FAILED: 'read_failed',
  CAPABILITY_STALE: 'capability_stale',
  NOT_READY: 'not_ready',
  RETIRED: 'retired',
  SUBMISSION_NOT_READY: 'submission_not_ready',
  ATTACH_IN_FLIGHT: 'attach_in_flight',
  ALREADY_ATTACHED: 'already_attached',
  DISPATCH_MISMATCH: 'dispatch_mismatch',
  ALREADY_DISPATCHED: 'already_dispatched',
} as const;

// The only user actions that can drive the session; each intent works once.
export const USER_INTENT_ACTIONS = {
  LAUNCH: 'launch',
  REVIEW: 'review',
  CREATE: 'create',
} as const;

// Coordinator states in which a first submit is still allowed (mirrors the existing submission rules).
export const SUBMITTABLE_STATUSES: readonly string[] = ['ready', 'invalid', 'keyUnavailable'];
