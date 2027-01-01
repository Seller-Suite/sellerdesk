import { WorkspaceRole, orderDetailSchema } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { createActorBoundInvoiceDraftRoutes } from '../../../src/modules/orders/invoiceDraftRoutes';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ITEM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const user = { id: USER_ID, name: 'TEST-ONLY user', role: 'user' };
const order = orderDetailSchema.parse({
  id: ORDER_ID,
  version: 1,
  orderNumber: 'ORD-000001',
  customerId: ITEM_ID,
  conversationId: null,
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  fulfilmentMethod: 'pickup',
  items: [
    {
      lineId: ITEM_ID,
      variantId: ITEM_ID,
      productName: 'TEST-ONLY item',
      variantLabel: null,
      sku: 'TEST-ONLY private SKU',
      quantity: 1,
      unitPriceMinor: 100,
      taxBasisPoints: 0,
      discountMinor: 0,
      grossMinor: 100,
      netMinor: 100,
      taxMinor: 0,
      totalMinor: 100,
    },
  ],
  totals: { subtotalMinor: 100, discountMinor: 0, taxMinor: 0, shippingMinor: 0, totalMinor: 100 },
  shippingAddress: null,
  notes: 'TEST-ONLY private note',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 100 },
});

/** The real createApp and ordinary order router run with every order write gate off. */
function setup(mounted: boolean) {
  const getSessionUser = jest.fn(async () => user);
  const findMembership = jest.fn(async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.OWNER }));
  const readOrder = jest.fn(async () => order);
  const forbiddenWrite = jest.fn(async () => {
    throw new Error('Synthetic write must never be reached');
  });
  const orderRoutes = createOrderRoutes({
    getSessionUser,
    findMembership,
    readOrder,
    listOrders: forbiddenWrite,
    createOrder: forbiddenWrite,
    createEnabled: false,
    manualCreateEnabled: false,
    confirmOrder: forbiddenWrite,
    cancelOrder: forbiddenWrite,
    processOrder: forbiddenWrite,
    packOrder: forbiddenWrite,
    shipOrder: forbiddenWrite,
    deliverOrder: forbiddenWrite,
    unpackOrder: forbiddenWrite,
    returnOrderToOrigin: forbiddenWrite,
    requestReturn: forbiddenWrite,
    approveReturn: forbiddenWrite,
    rejectReturn: forbiddenWrite,
    receiveReturn: forbiddenWrite,
    closeReturn: forbiddenWrite,
    restockReturn: forbiddenWrite,
  });
  const invoiceDraftRoutes = createActorBoundInvoiceDraftRoutes({
    getSessionUser,
    findMembership,
    readOrder,
  });
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    orderRoutes,
    ...(mounted ? { invoiceDraftRoutes } : {}),
  });
  return { app, getSessionUser, findMembership, readOrder, forbiddenWrite };
}
const base = `/api/workspaces/${WORKSPACE_ID}/orders`;
const path = `${base}/${ORDER_ID}/invoice-draft`;
const requestInit = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ expectedMemberId: MEMBER_ID }),
};

it('mounts the distinct read ahead of ordinary order middleware without enabling adjacent writes', async () => {
  const { app, getSessionUser, findMembership, readOrder, forbiddenWrite } = setup(true);
  const response = await app.request(path, requestInit);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(getSessionUser).toHaveBeenCalledTimes(2);
  expect(findMembership).toHaveBeenCalledTimes(2);
  expect(readOrder).toHaveBeenCalledTimes(1);
  const body = JSON.stringify(await response.json());
  expect(body).toContain('ORD-000001');
  expect(body).not.toContain('TEST-ONLY private note');
  expect(body).not.toContain('TEST-ONLY private SKU');
  expect((await app.request(base, requestInit)).status).toBe(503);
  expect(forbiddenWrite).not.toHaveBeenCalled();
});

it('is absent without the explicit read-router dependency', async () => {
  const { app, readOrder, forbiddenWrite } = setup(false);
  expect((await app.request(path, requestInit)).status).toBe(404);
  expect(readOrder).not.toHaveBeenCalled();
  expect(forbiddenWrite).not.toHaveBeenCalled();
});
