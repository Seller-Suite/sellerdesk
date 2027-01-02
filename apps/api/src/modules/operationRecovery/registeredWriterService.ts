import { recordLedgerEntry } from '../orderPayments/recordLedgerEntry';
import { createRegisteredManualOrder } from '../orders/createOrder';
import { adjustRegisteredStock } from '../productManagement/adjustStock';
import { createRegisteredProduct } from '../productManagement/createRegisteredProduct';
import { catalogWritePolicy } from '../productManagement/policy';

import type { RegisteredWriterService } from './registeredWriterRoutes';

/** Staged dispatcher forwards only the validated input to the real transactional writer. */
export const dispatchRegisteredWrite: RegisteredWriterService = async (db, actor, command) => {
  const token = { operationId: command.operationId, fingerprint: command.fingerprint };
  const idempotencyKey = token.operationId;
  switch (command.kind) {
    case 'manual_order_create':
      await createRegisteredManualOrder(
        db,
        { ...actor, idempotencyKey, input: command.input },
        token
      );
      break;
    case 'product_create':
      await createRegisteredProduct(db, { actor, token, input: command.input }, catalogWritePolicy);
      break;
    case 'stock_adjustment':
      await adjustRegisteredStock(db, {
        actor,
        token,
        variantId: command.variantId,
        input: command.input,
      });
      break;
    case 'payment_record':
    case 'refund_record':
      await recordLedgerEntry(
        db,
        { ...actor, orderId: command.orderId, idempotencyKey, input: command.input },
        { enabled: true, token }
      );
      break;
  }
};
