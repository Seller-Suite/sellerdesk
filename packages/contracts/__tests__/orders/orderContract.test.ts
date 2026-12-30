import { z } from 'zod';

import {
  ORDER_CONTRACT_ACCEPT_VALUE,
  ORDER_CONTRACT_PATH_PATTERN,
  ORDER_CONTRACT_V2_MEDIA_TYPE,
  ORDER_CONTRACT_VERSIONS,
  compatibleOrderDetailResponseSchema,
  compatibleOrderStepResponseSchema,
  compatibleRestockReturnResponseSchema,
  isLegacyRepresentable,
  legacyOrderDetailResponseSchema,
  legacyOrderDetailSchema,
  legacyOrderStepResponseSchema,
  legacyPublicOrderSchema,
  legacyRestockReturnResponseSchema,
  orderDetailResponseSchema,
  orderDetailSchema,
  orderStepResponseSchema,
  publicOrderSchema,
  resolveOrderContractVersion,
  restockReturnResponseSchema,
  toLegacyOrderDetail,
  toLegacyPublicOrder,
  type OrderDetail,
  type PublicOrder,
} from '../../src';
import {
  oldOrderDetailResponseSchema,
  oldOrderDetailSchema,
  oldOrderStepResponseSchema,
  oldPublicOrderSchema,
  oldRestockReturnResponseSchema,
} from '../utils/oldOrderContract';

/** A valid v4 UUID built from one repeated hex digit. */
const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

const address = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550123',
  line1: '1 Example Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  country: 'IN',
};

/** A current-shape order with the given method and address. */
function buildOrder(overrides: Partial<PublicOrder> = {}): PublicOrder {
  return {
    id: ID('4'),
    version: 3,
    orderNumber: 'ORD-000123',
    customerId: ID('1'),
    conversationId: null,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'courier',
    items: [
      {
        lineId: ID('3'),
        variantId: ID('2'),
        productName: 'Cotton kurta',
        variantLabel: 'M / Blue',
        sku: 'KUR-M-BL',
        quantity: 2,
        unitPriceMinor: 10_000,
        taxBasisPoints: 500,
        discountMinor: 0,
        grossMinor: 20_000,
        netMinor: 20_000,
        taxMinor: 1_000,
        totalMinor: 21_000,
      },
    ],
    totals: {
      subtotalMinor: 20_000,
      discountMinor: 0,
      taxMinor: 1_000,
      shippingMinor: 0,
      totalMinor: 21_000,
    },
    shippingAddress: address,
    notes: null,
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

const payment = { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 21_000 };
const detailOf = (order: PublicOrder): OrderDetail => ({ ...order, payment });
const pickup = buildOrder({ fulfilmentMethod: 'pickup', shippingAddress: null });

describe('resolveOrderContractVersion', () => {
  it.each([
    [undefined, 1],
    [null, 1],
    ['', 1],
    [';q=1', 1],
    [',, ;q=1, application/json', 1],
    [`;q=1, ${ORDER_CONTRACT_V2_MEDIA_TYPE},`, 2],
    ['*/*', 1],
    ['application/json', 1],
    ['application/vnd.sellerdesk.orders.v3+json', 1],
    ['application/vnd.sellerdesk.orders.v2', 1],
    [`${ORDER_CONTRACT_V2_MEDIA_TYPE};q=0`, 1],
    [`${ORDER_CONTRACT_V2_MEDIA_TYPE};q=oops`, 1],
    [ORDER_CONTRACT_V2_MEDIA_TYPE, 2],
    [ORDER_CONTRACT_V2_MEDIA_TYPE.toUpperCase(), 2],
    [`application/json, ${ORDER_CONTRACT_V2_MEDIA_TYPE};q=0.5`, 2],
    [`  ${ORDER_CONTRACT_V2_MEDIA_TYPE} ; q=1 `, 2],
    [ORDER_CONTRACT_ACCEPT_VALUE, 2],
  ])('reads %j as contract %i', (accept, version) => {
    expect(resolveOrderContractVersion(accept)).toBe(version);
  });

  it('names the two contract versions', () => {
    expect(ORDER_CONTRACT_VERSIONS).toEqual({ LEGACY: 1, FULFILMENT_METHOD: 2 });
  });

  it('applies to the order endpoints and nothing else', () => {
    for (const path of [
      '/api/workspaces/abc/orders',
      '/api/workspaces/abc/orders/',
      '/api/workspaces/abc/orders/search',
      '/api/workspaces/abc/orders/123/confirm',
    ]) {
      expect(ORDER_CONTRACT_PATH_PATTERN.test(path)).toBe(true);
    }
    for (const path of [
      '/api/workspaces/abc/products',
      '/api/workspaces/abc/orders-archive',
      '/api/workspaces',
      '/api/auth/orders',
    ]) {
      expect(ORDER_CONTRACT_PATH_PATTERN.test(path)).toBe(false);
    }
  });
});

describe('the legacy contract is exactly what installed clients had', () => {
  it.each([
    ['public order', legacyPublicOrderSchema, oldPublicOrderSchema],
    ['order detail', legacyOrderDetailSchema, oldOrderDetailSchema],
    ['detail response', legacyOrderDetailResponseSchema, oldOrderDetailResponseSchema],
    ['step response', legacyOrderStepResponseSchema, oldOrderStepResponseSchema],
    ['restock response', legacyRestockReturnResponseSchema, oldRestockReturnResponseSchema],
  ])('describes the %s as the frozen schema does', (_name, current, frozen) => {
    expect(z.toJSONSchema(current)).toEqual(z.toJSONSchema(frozen));
  });

  it('keeps historical address, nested item, amount, currency and status constraints frozen', () => {
    const legacy = oldPublicOrderSchema.parse(toLegacyPublicOrder(buildOrder()));
    const item = legacy.items[0]!;
    const invalid = [
      { currency: 'USD' },
      { status: 'draft' },
      { paymentStatus: 'pending' },
      { fulfilmentStatus: 'ready_for_pickup' },
      { returnStatus: 'pending' },
      { version: 2_147_483_648 },
      { items: [{ ...item, quantity: 10_001 }] },
      { items: [{ ...item, taxBasisPoints: 10_001 }] },
      { items: [{ ...item, productName: 'x'.repeat(201) }] },
      { items: [{ ...item, newField: true }] },
      { totals: { ...legacy.totals, totalMinor: 2_147_483_648 } },
      { totals: { ...legacy.totals, newField: true } },
      { shippingAddress: { ...address, postalCode: '012345' } },
      { shippingAddress: { ...address, phone: '12345' } },
      { shippingAddress: { ...address, country: 'in' } },
      { shippingAddress: { ...address, recipientName: 'x'.repeat(121) } },
      { shippingAddress: { ...address, newField: true } },
    ];
    for (const override of invalid) {
      expect(oldPublicOrderSchema.safeParse({ ...legacy, ...override }).success).toBe(false);
    }
    expect(
      oldPublicOrderSchema.safeParse({
        ...legacy,
        version: 2_147_483_647,
        items: [{ ...item, quantity: 10_000, taxBasisPoints: 10_000 }],
        shippingAddress: { ...address, country: 'US', postalCode: '02108' },
      }).success
    ).toBe(true);
    // Gross payment/refund totals may exceed the minor-unit cap; net paid and remaining may not.
    expect(
      oldOrderDetailSchema.safeParse({
        ...legacy,
        payment: { ...payment, paidMinor: 2_147_483_648, refundedMinor: 2_147_483_648 },
      }).success
    ).toBe(true);
    expect(
      oldOrderDetailSchema.safeParse({
        ...legacy,
        payment: { ...payment, netPaidMinor: 2_147_483_648 },
      }).success
    ).toBe(false);
    expect(
      oldRestockReturnResponseSchema.safeParse({
        order: legacy,
        restocked: [{ orderItemId: ID('5'), quantity: 10_001 }],
      }).success
    ).toBe(false);
  });

  it('keeps the current contract different from the old one, so the boundary is real', () => {
    expect(z.toJSONSchema(publicOrderSchema)).not.toEqual(z.toJSONSchema(oldPublicOrderSchema));
    expect(oldPublicOrderSchema.safeParse(buildOrder()).success).toBe(false);
    expect(publicOrderSchema.safeParse(toLegacyPublicOrder(buildOrder())).success).toBe(false);
  });

  it('produces for a courier order a payload the old strict schemas accept', () => {
    const order = buildOrder();
    const legacy = toLegacyPublicOrder(order);
    expect(oldPublicOrderSchema.safeParse(legacy).success).toBe(true);
    expect(Object.keys(legacy ?? {}).sort()).toEqual(
      Object.keys(oldPublicOrderSchema.shape).sort()
    );
    expect(legacy).not.toHaveProperty('fulfilmentMethod');
    expect(legacy?.shippingAddress).toEqual(address);
    const detail = toLegacyOrderDetail(detailOf(order));
    expect(oldOrderDetailSchema.safeParse(detail).success).toBe(true);
    expect(oldOrderStepResponseSchema.safeParse({ order: legacy }).success).toBe(true);
    expect(
      oldRestockReturnResponseSchema.safeParse({
        order: legacy,
        restocked: [{ orderItemId: ID('5'), quantity: 1 }],
      }).success
    ).toBe(true);
  });

  it('refuses to represent any order that is not a courier order with an address', () => {
    expect(toLegacyPublicOrder(pickup)).toBeNull();
    expect(
      toLegacyPublicOrder(buildOrder({ fulfilmentMethod: 'counter', shippingAddress: null }))
    ).toBeNull();
    // Address-bearing but not courier: the old shape would hide the method, so it is refused too.
    expect(toLegacyPublicOrder(buildOrder({ fulfilmentMethod: 'local_delivery' }))).toBeNull();
    expect(toLegacyOrderDetail(detailOf(pickup))).toBeNull();
    expect(
      toLegacyOrderDetail(detailOf(buildOrder({ fulfilmentMethod: 'local_delivery' })))
    ).toBeNull();
    // A courier row with no address cannot exist, and none is made up if one is passed in.
    expect(toLegacyPublicOrder(buildOrder({ shippingAddress: null }))).toBeNull();
    expect(isLegacyRepresentable(buildOrder())).toBe(true);
    expect(isLegacyRepresentable(pickup)).toBe(false);
  });
});

describe('compatible response schemas accept either server', () => {
  it('accepts the current shape unchanged, including address-free orders', () => {
    const step = { order: pickup };
    expect(compatibleOrderStepResponseSchema.parse(step)).toEqual(step);
    const detail = { order: detailOf(pickup) };
    expect(compatibleOrderDetailResponseSchema.parse(detail)).toEqual(detail);
    const restock = { order: pickup, restocked: [{ orderItemId: ID('5'), quantity: 1 }] };
    expect(compatibleRestockReturnResponseSchema.parse(restock)).toEqual(restock);
  });

  it('lifts an old server response to a courier order, and round-trips a courier order through the legacy shape', () => {
    const courier = buildOrder();
    const legacyStep = { order: oldPublicOrderSchema.parse(toLegacyPublicOrder(courier)) };
    expect(compatibleOrderStepResponseSchema.parse(legacyStep)).toEqual({ order: courier });
    const legacyDetail = {
      order: oldOrderDetailSchema.parse(toLegacyOrderDetail(detailOf(courier))),
    };
    expect(compatibleOrderDetailResponseSchema.parse(legacyDetail)).toEqual({
      order: detailOf(courier),
    });
    const legacyRestock = {
      order: legacyStep.order,
      restocked: [{ orderItemId: ID('5'), quantity: 2 }],
    };
    expect(compatibleRestockReturnResponseSchema.parse(legacyRestock)).toEqual({
      order: courier,
      restocked: legacyRestock.restocked,
    });
  });

  it('still rejects shapes neither contract produces', () => {
    const legacy = toLegacyPublicOrder(buildOrder());
    expect(
      compatibleOrderStepResponseSchema.safeParse({ order: { ...legacy, extra: true } }).success
    ).toBe(false);
    expect(
      compatibleOrderStepResponseSchema.safeParse({
        order: { ...buildOrder(), fulfilmentMethod: 'drone' },
      }).success
    ).toBe(false);
    expect(
      compatibleOrderStepResponseSchema.safeParse({ order: { ...legacy, shippingAddress: null } })
        .success
    ).toBe(false);
    expect(compatibleOrderDetailResponseSchema.safeParse({ order: legacy }).success).toBe(false);
  });

  it('keeps the strict current schemas strict', () => {
    expect(
      orderStepResponseSchema.safeParse({ order: toLegacyPublicOrder(buildOrder()) }).success
    ).toBe(false);
    expect(orderDetailResponseSchema.safeParse({ order: detailOf(buildOrder()) }).success).toBe(
      true
    );
    expect(orderDetailSchema.safeParse({ ...detailOf(buildOrder()), extra: 1 }).success).toBe(
      false
    );
    expect(
      restockReturnResponseSchema.safeParse({ order: buildOrder(), restocked: [] }).success
    ).toBe(true);
  });
});
