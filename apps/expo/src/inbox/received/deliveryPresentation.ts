import type { InboxMessage } from '@repo/contracts';

import { deliveryStrings } from './deliveryStrings';

type DeliveryLabel = { label: string; warning: boolean };

const states = {
  pending: deliveryStrings.pending,
  sent: deliveryStrings.sent,
  delivered: deliveryStrings.delivered,
  read: deliveryStrings.read,
  failed: deliveryStrings.failed,
} satisfies Record<NonNullable<InboxMessage['deliveryStatus']>, string>;

/** Server facts only. No optimistic status, delivery ticks, or local eligibility computation. */
export function deliveryPresentation(message: InboxMessage): DeliveryLabel[] {
  if (message.direction !== 'outgoing' || message.isPrivate || message.origin === 'customer')
    return [];

  const labels: DeliveryLabel[] = [];
  // An abandoned attempt may have reached the recipient. Do not call it failed or sent.
  if (message.sendAbandoned) {
    labels.push(
      { label: deliveryStrings.unconfirmed, warning: true },
      { label: deliveryStrings.firstAttemptMayHaveGoneThrough, warning: false }
    );
  }
  // Partial delivery is not a successful delivery of the whole message.
  if (message.partialDelivery) {
    labels.push({ label: deliveryStrings.partial, warning: true });
  }
  if (!message.sendAbandoned && !message.partialDelivery && message.deliveryStatus !== null) {
    labels.push({
      label: states[message.deliveryStatus],
      warning: message.deliveryStatus === 'failed',
    });
  }
  if (
    !message.partialDelivery &&
    message.retryEligible &&
    (message.sendAbandoned || message.deliveryStatus === 'failed')
  ) {
    labels.push({ label: deliveryStrings.retryEligible, warning: false });
  }
  return labels;
}
