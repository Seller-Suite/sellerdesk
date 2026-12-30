import { createIdempotencyKey } from '@repo/api-client';

import { createProductSubmission } from '../createProductSubmission/createProductSubmission';
import type { AddProductOwner } from './types';

let sharedOwner: AddProductOwner | undefined;
let openCounter = 0;

/** Return the one coordinator for this app session so a route remount cannot clear an uncertain write. */
export function getAddProductOwner(): AddProductOwner {
  sharedOwner ??= createProductSubmission(createIdempotencyKey);
  return sharedOwner;
}

/** Make an open id that is never reused, because a finished or denied open stays closed for its id. */
export function nextAddProductOpenId(): string {
  openCounter += 1;
  return `add-product-open-${openCounter}`;
}
