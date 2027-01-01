import {
  CHAT_ORDER_DEFAULT_REFUSAL_MESSAGE,
  CHAT_ORDER_REFUSAL_MESSAGES,
  CHAT_ORDER_RETRYABLE_REFUSALS,
} from './constants';

// The seller-facing sentence for a refusal reason; unknown reasons get a generic line, never raw data.
export function describeRefusal(reason: string): string {
  return CHAT_ORDER_REFUSAL_MESSAGES[reason] ?? CHAT_ORDER_DEFAULT_REFUSAL_MESSAGE;
}

// Whether the seller can reasonably start the same launch again.
export function canRetryRefusal(reason: string): boolean {
  return CHAT_ORDER_RETRYABLE_REFUSALS.includes(reason);
}
