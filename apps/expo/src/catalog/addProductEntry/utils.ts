import { createPlatformOperationRecoveryStore } from '../../operationRecovery';
import { createRecoverableProductSubmission } from '../createProductRecovery/createRecoverableProductSubmission';
import { createProductRecoveryPort } from '../createProductRecovery/createProductRecoveryPort';
import type { AddProductOwner } from './types';

let sharedOwner: AddProductOwner | undefined;
let openCounter = 0;

/** Return the one coordinator for this app session so a route remount cannot clear an unconfirmed write. */
export function getAddProductOwner(): AddProductOwner {
  sharedOwner ??= createRecoverableProductSubmission({
    createStore: createPlatformOperationRecoveryStore,
    createPort: createProductRecoveryPort,
  });
  return sharedOwner;
}

/** Make an open id that is never reused, because a finished or denied open stays closed for its id. */
export function nextAddProductOpenId(): string {
  openCounter += 1;
  return `add-product-open-${openCounter}`;
}
