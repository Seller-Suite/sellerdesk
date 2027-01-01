import type {
  OperationRecoveryKind,
  OperationRecoveryResponse,
  OperationRecoveryToken,
  Permission,
} from '@repo/contracts';
import type { Database } from '@repo/database';

export type RecoveryActor = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
};
const operationPermission: Readonly<Record<OperationRecoveryKind, Permission>> = {
  manual_order_create: 'orders.create',
  product_create: 'products.write',
  stock_adjustment: 'products.write',
  payment_record: 'orders.recordPayment',
  refund_record: 'orders.recordRefund',
};

/** Canonical permission required to inspect or resolve a receipt for this operation. */
export function requiredRecoveryPermission(kind: OperationRecoveryKind): Permission {
  return operationPermission[kind];
}

export class OperationRecoveryError extends Error {
  constructor(readonly kind: 'forbidden' | 'unavailable' | 'invalid') {
    super(kind);
    this.name = 'OperationRecoveryError';
  }
}

export type OperationRecoveryServices = {
  prepareOperation: (
    db: Database,
    actor: RecoveryActor,
    kind: OperationRecoveryKind,
    token: OperationRecoveryToken
  ) => Promise<OperationRecoveryResponse>;
  readOperationStatus: (
    db: Database,
    actor: RecoveryActor,
    token: OperationRecoveryToken
  ) => Promise<OperationRecoveryResponse>;
  fenceOperation: (
    db: Database,
    actor: RecoveryActor,
    token: OperationRecoveryToken
  ) => Promise<OperationRecoveryResponse>;
};
