import { CHAT_HOST_REFUSALS } from '../chatLinkedOrderHost/constants';
import { CHAT_ORDER_REFUSALS } from '../chatLinkedOrder/constants';

// Hard-false: nothing shows the chat order action until durable unknown-outcome recovery exists
// (docs/order-management/manualOrderCreateRecoveryBlocker.md). Pass `enabled` explicitly only in tests.
export const CHAT_LINKED_ORDER_ACTION_ENABLED: boolean = false;

// Width, in logical pixels, from which the order panel sits beside the conversation instead of over it.
export const CHAT_ORDER_WIDE_LAYOUT_MIN_WIDTH = 1024;

export const CHAT_ORDER_LABELS = {
  launch: 'Create order from this chat',
  launchHint: 'Opens an order draft for this conversation and its linked customer',
  close: 'Close order draft',
  dismiss: 'Dismiss',
  retry: 'Try again',
  checking: 'Checking order access…',
  panelTitle: 'Order from this conversation',
  linkedCustomer: 'Linked customer',
} as const;

// What the seller sees for each refusal. None carries customer, conversation or payload data.
export const CHAT_ORDER_REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  [CHAT_HOST_REFUSALS.DISABLED]: 'Creating an order from a chat is not available yet.',
  [CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE]:
    'Creating an order from a chat is paused until earlier order attempts can be verified.',
  [CHAT_HOST_REFUSALS.RECOVERY_PENDING]:
    'An earlier order attempt for this customer is still being verified. Try again after it is resolved.',
  [CHAT_HOST_REFUSALS.READ_FAILED]:
    'This conversation could not be loaded. Check your connection and try again.',
  [CHAT_HOST_REFUSALS.CAPABILITY_STALE]:
    'Your access or workspace changed, so this order draft was closed. Start again to continue.',
  [CHAT_HOST_REFUSALS.ACTOR_UNAVAILABLE]: 'Order access could not be confirmed. Try again.',
  [CHAT_HOST_REFUSALS.CONVERSATION_INVALID]: 'This conversation cannot start an order.',
  [CHAT_ORDER_REFUSALS.CUSTOMER_NOT_LINKED]:
    'This conversation is not linked to a saved customer. Link the customer first, or create the order from Orders.',
  [CHAT_ORDER_REFUSALS.PERMISSION_MISSING]:
    'You do not have permission to create orders from chats.',
  [CHAT_ORDER_REFUSALS.WRITE_UNAVAILABLE]: 'Order creation is not available for this workspace.',
  [CHAT_ORDER_REFUSALS.CURRENCY_UNAVAILABLE]:
    'Order creation is not available for this workspace currency.',
};

export const CHAT_ORDER_DEFAULT_REFUSAL_MESSAGE = 'This order draft could not be opened.';

// Refusals a seller can reasonably retry from the same conversation.
export const CHAT_ORDER_RETRYABLE_REFUSALS: readonly string[] = [
  CHAT_HOST_REFUSALS.READ_FAILED,
  CHAT_HOST_REFUSALS.CAPABILITY_STALE,
  CHAT_HOST_REFUSALS.ACTOR_UNAVAILABLE,
];
