import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { orders, productVariants, stockMovements } from '@repo/database';

import { confirmOrder } from '../../../src/modules/orders/confirmOrder';
import type { ConfirmOrderRequest } from '../../../src/modules/orders/types';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const id = (n: number) => `${n.toString().padStart(8, '0')}-1111-4111-8111-111111111111`;
const workspaceId = id(1);
const memberId = id(2);
const orderId = id(3);
const variantId = id(4);
const productId = id(5);
const conversationId = id(6);
const request: ConfirmOrderRequest = {
  workspaceId,
  memberId,
  orderId,
  permissions: permissionsForRole(WorkspaceRole.AGENT),
};
const workspace = [{ id: workspaceId }];
const actor = [{ role: WorkspaceRole.AGENT }];
const stamp = new Date('2026-12-01T00:00:00.000Z');
const order = {
  id: orderId,
  version: 2,
  orderNumber: 'TEST-000001',
  customerId: id(7),
  conversationId,
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  subtotalMinor: 300,
  discountMinor: 0,
  taxMinor: 0,
  shippingMinor: 0,
  totalMinor: 300,
  shipRecipientName: 'TEST-ONLY Recipient',
  shipPhone: '+12025550101',
  shipLine1: 'TEST-ONLY Address',
  shipLine2: null,
  shipCity: 'TEST-ONLY City',
  shipState: 'TEST',
  shipPostalCode: '00000',
  shipCountry: 'US',
  notes: null,
  internalNote: 'TEST-ONLY internal',
  createdAt: stamp,
  updatedAt: stamp,
  workspaceId,
  createdByMemberId: memberId,
  idempotencyKey: 'TEST-ONLY key',
  requestHash: 'f'.repeat(64),
};
const confirmed = { ...order, status: 'confirmed' };
const first = {
  id: id(8),
  position: 1,
  variantId,
  productName: 'TEST product',
  variantLabel: 'TEST variant',
  sku: 'TEST-SKU',
  quantity: 1,
  unitPriceMinor: 100,
  taxBasisPoints: 0,
  discountMinor: 0,
  grossMinor: 100,
  netMinor: 100,
  taxMinor: 0,
  totalMinor: 100,
  purchasePriceMinor: 25,
};
const second = {
  ...first,
  id: id(9),
  position: 2,
  quantity: 2,
  grossMinor: 200,
  netMinor: 200,
  totalMinor: 200,
};
const items = [first, second];
const parent = [{ productId }];
const product = [{ id: productId, status: 'active' }];
const level = { id: variantId, productId, variantStatus: 'active', onHand: 10, reserved: 7 };
const reservations = items.map((item) => ({
  orderItemId: item.id,
  variantId: item.variantId,
  quantity: item.quantity,
}));

describe('confirmOrder transaction', () => {
  it('denies missing permission and malformed actors before database access', async () => {
    const { db, calls } = createFakeDatabase([]);
    await expect(confirmOrder(db, { ...request, permissions: [] })).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await expect(confirmOrder(db, { ...request, memberId: 'invalid' })).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(calls).toEqual([]);
  });

  it.each([[[]], [[{ role: 'unknown-test-role' }]]])(
    'denies stale or invalid actor before reading order',
    async (members) => {
      const { db, calls } = createFakeDatabase([workspace, members]);
      await expect(confirmOrder(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
      expect(argsOf(calls, 'for')).toHaveLength(2);
      expect(argsOf(calls, 'insert')).toEqual([]);
    }
  );

  it('returns not found after locking the actor and looking up the scoped order', async () => {
    const { db, calls } = createFakeDatabase([workspace, actor, []]);
    await expect(confirmOrder(db, request)).rejects.toMatchObject({ kind: 'not_found' });
    expect(argsOf(calls, 'for').map(([mode]) => mode)).toEqual(['share', 'share', 'update']);
  });

  it('writes one reservation per line and one update per variant, then confirms', async () => {
    const { db, calls } = createFakeDatabase([
      workspace,
      actor,
      [order],
      items,
      parent,
      product,
      [level],
      [],
      [],
      [confirmed],
    ]);
    const result = await confirmOrder(db, request);
    expect(result).toMatchObject({
      replayed: false,
      order: { id: orderId, status: 'confirmed', conversationId },
    });
    expect(argsOf(calls, 'insert')).toEqual([[stockMovements]]);
    expect(argsOf(calls, 'values')).toEqual([
      [
        reservations.map((row) => ({
          ...row,
          workspaceId,
          kind: 'reserve',
          createdByMemberId: memberId,
        })),
      ],
    ]);
    expect(argsOf(calls, 'update')).toEqual([[productVariants], [orders]]);
    expect(argsOf(calls, 'for').map(([mode]) => mode)).toEqual([
      'share',
      'share',
      'update',
      'share',
      'update',
    ]);
  });

  it('replays only a confirmed order with exactly matching per-line reservations and redacts inbox link', async () => {
    const { db, calls } = createFakeDatabase([workspace, actor, [confirmed], items, reservations]);
    const result = await confirmOrder(db, {
      ...request,
      permissions: request.permissions.filter((p) => p !== 'inbox.read'),
    });
    expect(result).toMatchObject({
      replayed: true,
      order: { status: 'confirmed', conversationId: null },
    });
    expect(result.order).not.toHaveProperty('internalNote');
    expect(argsOf(calls, 'insert')).toEqual([]);
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('rejects missing or mismatched reservation records instead of replaying a corrupt order', async () => {
    for (const recorded of [[], [{ ...reservations[0], quantity: 99 }, reservations[1]]]) {
      const { db, calls } = createFakeDatabase([workspace, actor, [confirmed], items, recorded]);
      await expect(confirmOrder(db, request)).rejects.toThrow('order_reservation_missing');
      expect(argsOf(calls, 'update')).toEqual([]);
    }
  });

  it('rejects a cancelled order without touching variants', async () => {
    const { db, calls } = createFakeDatabase([
      workspace,
      actor,
      [{ ...order, status: 'cancelled' }],
      items,
    ]);
    await expect(confirmOrder(db, request)).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(argsOf(calls, 'update')).toEqual([]);
    expect(argsOf(calls, 'for')).toHaveLength(3);
  });

  it.each([
    [product, [{ ...level, variantStatus: 'archived' }]],
    [[{ id: productId, status: 'archived' }], [level]],
    [product, [{ ...level, reserved: 8 }]],
  ])('rejects unavailable or insufficient stock before any write', async (products, variants) => {
    const { db, calls } = createFakeDatabase([
      workspace,
      actor,
      [order],
      items,
      parent,
      products,
      variants,
    ]);
    await expect(confirmOrder(db, request)).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(argsOf(calls, 'insert')).toEqual([]);
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('fails closed when variants or parent products disappear', async () => {
    const missing = createFakeDatabase([workspace, actor, [order], items, [], []]);
    await expect(confirmOrder(missing.db, request)).rejects.toThrow('order_variant_missing');
    const changed = createFakeDatabase([workspace, actor, [order], items, parent, [], [level]]);
    await expect(confirmOrder(changed.db, request)).rejects.toThrow('order_product_changed');
    expect(argsOf(changed.calls, 'insert')).toEqual([]);
  });

  it('propagates a failed final state write instead of reporting success', async () => {
    const { db } = createFakeDatabase([
      workspace,
      actor,
      [order],
      items,
      parent,
      product,
      [level],
      [],
      [],
      [],
    ]);
    await expect(confirmOrder(db, request)).rejects.toThrow('order_state_changed');
  });
});
