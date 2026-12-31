import { createIdempotencyKey } from '@repo/api-client';
import { createOrderSubmission } from '@repo/orders';

import type { CreateOrderOwner } from './types';

let sharedOwner: CreateOrderOwner | undefined;

/** Return the one coordinator for this app session so a route remount cannot clear an uncertain order. */
export function getCreateOrderOwner(): CreateOrderOwner {
  sharedOwner ??= createOrderSubmission();
  return sharedOwner;
}

/** Make an opaque opening id from a secure random source; a finished, denied or unresolved opening is never reused. */
export function nextCreateOrderOpenId(): string {
  return `order-open-${createIdempotencyKey()}`;
}
