import type { OperationRecoveryKind } from '@repo/contracts';
import type { Database } from '@repo/database';

import { recordLedgerEntry } from '../orderPayments/recordLedgerEntry';
import { createOrderPaymentRoutes } from '../orderPayments/routes';
import { createManualOrder } from '../orders/createOrder';
import { createOrderRoutes } from '../orders/routes';
import { adjustStock } from '../productManagement/adjustStock';
import { createProduct } from '../productManagement/createProduct';
import type { CatalogWritePolicy } from '../productManagement/types';
import { createProductRoutes } from '../products/routes';

import { createOperationRecoveryRoutes } from './routes';

/** Trusted deployment states, not a public request/config wire or an implemented environment flag. */
export type RecoveryDeploymentMode = 'off' | 'aware' | 'active' | 'draining';

export function recoveryDeploymentPlan(mode: RecoveryDeploymentMode = 'off') {
  switch (mode) {
    case 'off':
      return { aware: false, prepare: false, dispatch: false, resolve: false } as const;
    case 'aware':
      return { aware: true, prepare: false, dispatch: false, resolve: false } as const;
    case 'active':
      return { aware: true, prepare: true, dispatch: true, resolve: true } as const;
    case 'draining':
      return { aware: true, prepare: false, dispatch: false, resolve: true } as const;
    default:
      throw new Error('Invalid recovery deployment mode.');
  }
}

/**
 * Reject unsafe proposed transitions. A real deployment must additionally prove every prior binary
 * drained and all legacy writers aware before active; this pure check cannot prove runtime state.
 * After admission has opened, neither active nor draining may return to an unaware binary or turn
 * off resolution. No automatic retirement or receipt deletion is provided by this staging helper.
 */
export function assertRecoveryDeploymentTransition(
  previous: RecoveryDeploymentMode,
  next: RecoveryDeploymentMode
) {
  recoveryDeploymentPlan(previous);
  recoveryDeploymentPlan(next);
  const allowed: Record<RecoveryDeploymentMode, readonly RecoveryDeploymentMode[]> = {
    off: ['off', 'aware'],
    aware: ['off', 'aware', 'active'],
    active: ['active', 'draining'],
    draining: ['draining', 'active'],
  };
  if (!allowed[previous].includes(next)) throw new Error('Unsafe recovery deployment transition.');
}

type RecoveryDependencies = Parameters<typeof createOperationRecoveryRoutes>[0];
type Dependencies = {
  db: Database;
  catalogWritePolicy: CatalogWritePolicy;
  mode?: RecoveryDeploymentMode;
  getSessionUser: RecoveryDependencies['getSessionUser'];
  findMembership: RecoveryDependencies['findMembership'];
  order: Omit<
    Parameters<typeof createOrderRoutes>[0],
    'getSessionUser' | 'findMembership' | 'createOrder'
  >;
  product: Omit<
    Parameters<typeof createProductRoutes>[0],
    'db' | 'getSessionUser' | 'findMembership' | 'createProduct' | 'adjustStock'
  >;
  ledger: Omit<
    Parameters<typeof createOrderPaymentRoutes>[0],
    'getSessionUser' | 'findMembership' | 'recordLedgerEntry'
  >;
  recoveryServices: Pick<
    RecoveryDependencies,
    'prepareOperation' | 'readOperationStatus' | 'fenceOperation'
  >;
};

/**
 * Standalone staged composition, never mounted by actual startup. A single trusted mode sets ALL
 * five legacy adapters. Existing business gates stay completely independent. The registered
 * transport route owner must use the returned dispatch permission when composing its own router.
 * This does not prove a deployment or background job fleet is using the same mode.
 */
export function createStagedRecoveryDeployment({
  db,
  catalogWritePolicy,
  mode = 'off',
  getSessionUser,
  findMembership,
  order,
  product,
  ledger,
  recoveryServices,
}: Dependencies) {
  const plan = recoveryDeploymentPlan(mode);
  // Snapshot the independent business gates together with the trusted mode. Neither prepare nor
  // registered dispatch may grant a write capability that the corresponding ordinary route lacks.
  const kindEnabled: Readonly<Record<OperationRecoveryKind, boolean>> = Object.freeze({
    manual_order_create: order.createEnabled && order.manualCreateEnabled,
    product_create: product.createEnabled,
    stock_adjustment: product.stockAdjustEnabled,
    payment_record: ledger.writesEnabled,
    refund_record: ledger.writesEnabled,
  });
  const isRegisteredKindEnabled = (kind: OperationRecoveryKind) => kindEnabled[kind] === true;
  return {
    orderRoutes: createOrderRoutes({
      ...order,
      getSessionUser,
      findMembership,
      createOrder: (request) =>
        plan.aware
          ? createManualOrder(db, request, { recovery: 'recovery-aware' })
          : createManualOrder(db, request),
    }),
    productRoutes: createProductRoutes({
      ...product,
      db,
      getSessionUser,
      findMembership,
      createProduct: (request) =>
        plan.aware
          ? createProduct(db, request, catalogWritePolicy, { legacyKeyMode: 'recovery-aware' })
          : createProduct(db, request, catalogWritePolicy),
      adjustStock: (request) =>
        plan.aware
          ? adjustStock(db, request, catalogWritePolicy, { legacyKeyMode: 'recovery-aware' })
          : adjustStock(db, request, catalogWritePolicy),
    }),
    orderPaymentRoutes: createOrderPaymentRoutes({
      ...ledger,
      getSessionUser,
      findMembership,
      recordLedgerEntry: (request) =>
        plan.aware
          ? recordLedgerEntry(db, request, { enabled: false, legacyKeyMode: 'recovery-aware' })
          : recordLedgerEntry(db, request),
    }),
    operationRecoveryRoutes: createOperationRecoveryRoutes({
      ...recoveryServices,
      db,
      getSessionUser,
      findMembership,
      enabled: plan.resolve,
      prepareEnabled: plan.prepare,
      isPrepareKindEnabled: isRegisteredKindEnabled,
    }),
    registeredDispatchEnabled: plan.dispatch,
    isRegisteredKindEnabled,
  };
}
