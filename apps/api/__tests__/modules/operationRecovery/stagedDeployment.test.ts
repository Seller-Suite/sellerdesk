import { WorkspaceRole, type OperationRecoveryResponse } from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';

import { recordLedgerEntry } from '../../../src/modules/orderPayments/recordLedgerEntry';
import { createManualOrder } from '../../../src/modules/orders/createOrder';
import { adjustStock } from '../../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../../src/modules/productManagement/createProduct';
import {
  assertRecoveryDeploymentTransition,
  createStagedRecoveryDeployment,
  recoveryDeploymentPlan,
  type RecoveryDeploymentMode,
} from '../../../src/modules/operationRecovery/stagedDeployment';
import { createOperationRecoveryRoutes } from '../../../src/modules/operationRecovery/routes';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';
import { FULFILMENT_CONTRACT_HEADERS } from '../../utils/orderContract';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

jest.mock('../../../src/modules/orders/createOrder', () => ({ createManualOrder: jest.fn() }));
jest.mock('../../../src/modules/productManagement/createProduct', () => ({
  createProduct: jest.fn(),
}));
jest.mock('../../../src/modules/productManagement/adjustStock', () => ({ adjustStock: jest.fn() }));
jest.mock('../../../src/modules/orderPayments/recordLedgerEntry', () => ({
  recordLedgerEntry: jest.fn(),
}));

const db = {} as Database;
const catalogWritePolicy = jest.fn(() => true);
const target = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const idempotencyKey = '00000000-0000-4000-8000-000000000004';
const token = { operationId: idempotencyKey, fingerprint: 'a'.repeat(64) };
const recoveryInput = { ...token, expectedMemberId: MEMBER_ID };
const receipt = {
  ...token,
  kind: 'product_create',
  status: 'pending',
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
} as const satisfies OperationRecoveryResponse;
const prefix = `/api/workspaces/${WORKSPACE_ID}`;
const recoveryPrefix = `${prefix}/operation-recovery`;
const orderBody = {
  customerId: target,
  lines: [{ variantId: target, quantity: 1 }],
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550100',
    line1: 'TEST-ONLY Address',
    city: 'TEST-ONLY City',
    state: 'TEST-ONLY State',
    postalCode: '999999',
    country: 'IN',
  },
};
const productBody = { name: 'TEST-ONLY', variants: [{ sku: 'TEST-1', salePriceMinor: 100 }] };
const stockBody = { quantity: 1, reason: 'TEST-ONLY Recount' };
const ledgerBody = { amountMinor: 100, method: 'upi', reference: 'TEST-ONLY' };
const prepare = jest.fn().mockResolvedValue(receipt);
const read = jest.fn().mockResolvedValue(receipt);
const fence = jest.fn().mockResolvedValue({ ...receipt, status: 'definitive_not_committed' });
const auth = {
  getSessionUser: async () => TEST_USER,
  findMembership: async (id: string) =>
    id === WORKSPACE_ID ? { memberId: MEMBER_ID, role: WorkspaceRole.ADMIN } : null,
};
const recoveryServices = {
  prepareOperation: prepare,
  readOperationStatus: read,
  fenceOperation: fence,
};
function setup(mode?: RecoveryDeploymentMode, enabled = true) {
  const routes = createStagedRecoveryDeployment({
    db,
    catalogWritePolicy,
    ...auth,
    ...(mode === undefined ? {} : { mode }),
    order: {
      ...UNUSED_FULFILMENT_STEPS,
      createEnabled: enabled,
      manualCreateEnabled: enabled,
      listOrders: jest.fn(),
      readOrder: jest.fn(),
      confirmOrder: jest.fn(),
      cancelOrder: jest.fn(),
    },
    product: { createEnabled: enabled, stockAdjustEnabled: enabled },
    ledger: { writesEnabled: enabled, readPaymentHistory: jest.fn() },
    recoveryServices,
  });
  const dispatch = jest.fn();
  const dispatchRouter = new Hono().post(`${recoveryPrefix}/dispatch`, (c) => {
    if (!routes.registeredDispatchEnabled || !routes.isRegisteredKindEnabled('product_create'))
      return c.json({ refused: true }, 503);
    dispatch();
    return c.json({ acknowledged: true }, 200);
  });
  const app = new Hono()
    .route('/', routes.orderRoutes)
    .route('/', routes.productRoutes)
    .route('/', routes.orderPaymentRoutes)
    .route('/', routes.operationRecoveryRoutes)
    .route('/', dispatchRouter);
  return { app, dispatch };
}
function send(app: ReturnType<typeof setup>['app'], path: string, body: unknown) {
  return app.request(path, {
    method: 'POST',
    headers: {
      ...FULFILMENT_CONTRACT_HEADERS,
      'content-type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}
async function oldWrites(app: ReturnType<typeof setup>['app']) {
  return Promise.all([
    send(app, `${prefix}/orders`, orderBody),
    send(app, `${prefix}/products`, productBody),
    send(app, `${prefix}/products/variants/${target}/stock-adjustments`, stockBody),
    send(app, `${prefix}/orders/${target}/payments`, ledgerBody),
    send(app, `${prefix}/orders/${target}/refunds`, ledgerBody),
  ]);
}
beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(createManualOrder)
    .mockResolvedValue({ order: { id: target }, replayed: false } as never);
  jest
    .mocked(createProduct)
    .mockResolvedValue({ product: { id: target }, replayed: false } as never);
  jest
    .mocked(adjustStock)
    .mockResolvedValue({ adjustment: {}, variant: {}, replayed: false } as never);
  jest
    .mocked(recordLedgerEntry)
    .mockResolvedValue({ entry: {}, ledger: {}, replayed: false } as never);
});

describe('staged recovery deployment composition', () => {
  it('retains the actual old adapter defaults and business routes when no mode was supplied', async () => {
    const { app, dispatch } = setup();
    expect((await oldWrites(app)).map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(createManualOrder).toHaveBeenCalledWith(db, expect.objectContaining({ idempotencyKey }));
    expect(createProduct).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ idempotencyKey }),
      catalogWritePolicy
    );
    expect(adjustStock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ idempotencyKey }),
      catalogWritePolicy
    );
    expect(recordLedgerEntry).toHaveBeenCalledTimes(2);
    for (const kind of ['payment', 'refund']) {
      expect(recordLedgerEntry).toHaveBeenCalledWith(
        db,
        expect.objectContaining({ idempotencyKey, input: expect.objectContaining({ kind }) })
      );
    }
    for (const route of ['prepare', 'status', 'fence', 'dispatch']) {
      expect(
        (
          await send(app, `${recoveryPrefix}/${route}`, {
            ...recoveryInput,
            kind: 'product_create',
          })
        ).status
      ).toBe(503);
    }
    expect([prepare, read, fence, dispatch].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it.each(['aware', 'active', 'draining'] as const)(
    'sets common-aware options for every actual legacy HTTP writer in %s mode',
    async (mode) => {
      const { app } = setup(mode);
      expect((await oldWrites(app)).map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      expect(createManualOrder).toHaveBeenCalledWith(
        db,
        expect.objectContaining({ idempotencyKey }),
        { recovery: 'recovery-aware' }
      );
      expect(createProduct).toHaveBeenCalledWith(
        db,
        expect.objectContaining({ idempotencyKey }),
        catalogWritePolicy,
        { legacyKeyMode: 'recovery-aware' }
      );
      expect(adjustStock).toHaveBeenCalledWith(
        db,
        expect.objectContaining({ idempotencyKey }),
        catalogWritePolicy,
        { legacyKeyMode: 'recovery-aware' }
      );
      expect(recordLedgerEntry).toHaveBeenCalledTimes(2);
      for (const kind of ['payment', 'refund']) {
        expect(recordLedgerEntry).toHaveBeenCalledWith(
          db,
          expect.objectContaining({ idempotencyKey, input: expect.objectContaining({ kind }) }),
          { enabled: false, legacyKeyMode: 'recovery-aware' }
        );
      }
    }
  );

  it.each(['off', 'aware', 'active', 'draining'] as const)(
    'never activates an independent ordinary writer gate in %s mode',
    async (mode) => {
      expect((await oldWrites(setup(mode, false).app)).map((r) => r.status)).toEqual([
        503, 503, 503, 503, 503,
      ]);
      expect(
        [createManualOrder, createProduct, adjustStock, recordLedgerEntry].map(
          (f) => jest.mocked(f).mock.calls.length
        )
      ).toEqual([0, 0, 0, 0]);
    }
  );

  it('active recovery cannot prepare or dispatch when the independent business gate is closed', async () => {
    const { app, dispatch } = setup('active', false);
    for (const kind of [
      'manual_order_create',
      'product_create',
      'stock_adjustment',
      'payment_record',
      'refund_record',
    ]) {
      expect(
        (await send(app, `${recoveryPrefix}/prepare`, { ...recoveryInput, kind })).status
      ).toBe(503);
    }
    expect((await send(app, `${recoveryPrefix}/dispatch`, recoveryInput)).status).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect((await send(app, `${recoveryPrefix}/status`, recoveryInput)).status).toBe(200);
    expect((await send(app, `${recoveryPrefix}/fence`, recoveryInput)).status).toBe(200);
  });

  it('drains with dispatch/new prepare closed but current status and fence independently reachable', async () => {
    assertRecoveryDeploymentTransition('active', 'draining');
    const { app, dispatch } = setup('draining');
    const prepared = await send(app, `${recoveryPrefix}/prepare`, {
      ...recoveryInput,
      kind: 'product_create',
    });
    expect(prepared.status).toBe(503);
    expect(prepared.headers.get('cache-control')).toBe('private, no-store');
    expect((await send(app, `${recoveryPrefix}/dispatch`, recoveryInput)).status).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    const status = await send(app, `${recoveryPrefix}/status`, recoveryInput);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual(receipt);
    const fenced = await send(app, `${recoveryPrefix}/fence`, recoveryInput);
    expect(fenced.status).toBe(200);
    expect(await fenced.json()).toEqual({ ...receipt, status: 'definitive_not_committed' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fence).toHaveBeenCalledTimes(1);
  });

  it('does not let disabled recovery middleware block another exact route and never allows a prepare-only override', async () => {
    const recovery = createOperationRecoveryRoutes({
      ...auth,
      db,
      ...recoveryServices,
      enabled: false,
      prepareEnabled: true,
    });
    const separateDispatch = new Hono().post(`${recoveryPrefix}/dispatch`, (c) =>
      c.json({ separate: true })
    );
    const app = new Hono().route('/', recovery).route('/', separateDispatch);
    expect((await send(app, `${recoveryPrefix}/dispatch`, {})).status).toBe(200);
    expect(
      (await send(app, `${recoveryPrefix}/prepare`, { ...recoveryInput, kind: 'product_create' }))
        .status
    ).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('defaults a directly enabled recovery router to prepare-denied absent an explicit kind gate', async () => {
    const recovery = createOperationRecoveryRoutes({
      ...auth,
      db,
      ...recoveryServices,
      enabled: true,
    });
    const app = new Hono().route('/', recovery);
    expect(
      (await send(app, `${recoveryPrefix}/prepare`, { ...recoveryInput, kind: 'product_create' }))
        .status
    ).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
    expect((await send(app, `${recoveryPrefix}/status`, recoveryInput)).status).toBe(200);
    expect((await send(app, `${recoveryPrefix}/fence`, recoveryInput)).status).toBe(200);
  });

  it('has explicit, non-bypassable transition rules and never treats draining as unaware', () => {
    expect(recoveryDeploymentPlan('draining')).toEqual({
      aware: true,
      prepare: false,
      dispatch: false,
      resolve: true,
    });
    expect(() => assertRecoveryDeploymentTransition('off', 'active')).toThrow();
    for (const mode of ['active', 'draining'] as const) {
      expect(() => assertRecoveryDeploymentTransition(mode, 'off')).toThrow();
      expect(() => assertRecoveryDeploymentTransition(mode, 'aware')).toThrow();
    }
    expect(() => assertRecoveryDeploymentTransition('off', 'aware')).not.toThrow();
    expect(() => assertRecoveryDeploymentTransition('aware', 'active')).not.toThrow();
    expect(() => recoveryDeploymentPlan('unexpected' as RecoveryDeploymentMode)).toThrow();
  });
});
