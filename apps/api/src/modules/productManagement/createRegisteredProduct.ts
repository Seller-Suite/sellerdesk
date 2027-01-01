import { operationRecoveryTokenSchema } from '@repo/contracts';
import type { Database } from '@repo/database';

import { executeRegisteredOperation, OperationRecoveryError } from '../operationRecovery/service';
import { PRODUCT_MESSAGES } from './constants';
import { createInTransaction, findTakenSkuFields, parseInput } from './createProduct';
import { ProductRequestError } from './errors';
import type { CatalogWritePolicy, CreateProductResult, RegisteredProductRequest } from './types';
import { hashProductRequest, isSkuConflict, isUuid } from './utils';

const RECOVERY_KIND = 'product_create';

/**
 * Creates one product only through its pre-registered recovery receipt. The receipt row is locked and the
 * legacy key is checked by the recovery service before this module's own key lock or any product write,
 * all in one transaction, and the receipt turns `committed` in that same transaction as the product rows.
 * The product request hash is the existing canonical one, recomputed here from the validated body and the
 * acting member; a client digest alone is never trusted. The recovery operation id is the idempotency key.
 * A receipt that is missing, not pending, already used, or whose key already has a product is refused as
 * `unavailable` and nothing is written; no failure here ever marks the receipt terminal.
 */
export async function createRegisteredProduct(
  db: Database,
  request: RegisteredProductRequest,
  canWriteCatalog: CatalogWritePolicy
): Promise<CreateProductResult> {
  const { actor } = request;
  if (!isUuid(actor.workspaceId) || !isUuid(actor.memberId) || !isUuid(actor.userId)) {
    throw new ProductRequestError('forbidden');
  }
  const token = operationRecoveryTokenSchema.safeParse(request.token);
  if (!token.success) {
    throw new ProductRequestError('validation_failed', {
      recoveryToken: PRODUCT_MESSAGES.RECOVERY_TOKEN_REQUIRED,
    });
  }
  const input = parseInput(request.input);
  const requestHash = hashProductRequest(actor.workspaceId, actor.memberId, input);
  try {
    return await executeRegisteredOperation(
      db,
      actor,
      RECOVERY_KIND,
      token.data,
      requestHash,
      async (tx, operationId) => {
        const result = await createInTransaction(
          tx,
          { actor, idempotencyKey: operationId, input },
          canWriteCatalog
        );
        // A replay means the key already held a product; never complete a receipt on a write we did not make.
        if (result.replayed) throw new OperationRecoveryError('unavailable');
        return result;
      }
    );
  } catch (error) {
    if (!isSkuConflict(error)) {
      throw error;
    }
    // A concurrent create won the unique index after the pre-check; the rollback left the receipt pending.
    const fields = await findTakenSkuFields(db, actor.workspaceId, input);
    throw new ProductRequestError(
      'sku_conflict',
      Object.keys(fields).length > 0 ? fields : { variants: PRODUCT_MESSAGES.SKU_CONFLICT }
    );
  }
}
