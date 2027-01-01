// Literal server delivery facts displayed in the received-only timeline, not composer actions.
export const deliveryStrings = {
  pending: 'Pending',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not delivered',
  partial: 'Partially delivered',
  unconfirmed: 'Delivery unconfirmed',
  firstAttemptMayHaveGoneThrough: 'The first attempt may have gone through.',
  retryEligible: 'Eligible for retry · Retry not available here',
} as const;
