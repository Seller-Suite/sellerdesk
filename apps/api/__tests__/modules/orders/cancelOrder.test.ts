import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import {
  orderItems,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';

import { cancelOrder } from '../../../src/modules/orders/cancelOrder';
import { OrderRequestError } from '../../../src/modules/orders/errors';
import type { CancelOrderRequest } from '../../../src/modules/orders/types';

const WORKSPACE_ID = '0b1c2d3e-4f50-4a61-8b72-9c83d4e5f607';
const ORDER_ID = '1c2d3e4f-5061-4b72-8c83-9d94e5f60718';
const MEMBER_ID = '2d3e4f50-6172-4c83-8d94-ae05f6071829';
const VARIANT_A = '3e4f5061-7283-4d94-8ea5-bf1607182930';
const VARIANT_B = '4f506172-8394-4ea5-8fb6-c02718293041';

/** A stable line id for the given position. */
function lineId(position: number): string {
  return `7283949a-b5c6-4d07-8e18-f2503a4b00${position}0`;
}

type Row = Record<string, unknown>;
type Fixture = {
  order?: Row | null;
  items: Row[];
  movements: Row[];
  variants: Row[];
  /** What the guarded order update returns; an empty list means the state changed under the lock. */
  updatedOrder?: Row[];
  /** The acting member's active-member row; omitted means an active agent, an empty list means no such member. */
  member?: Row[];
};
type Recorded = {
  inserted: Row[];
  variantUpdates: Row[];
  orderUpdates: Row[];
  tables: unknown[];
};

/** Builds a complete stored order row in the given state. */
function orderRow(overrides: Row = {}): Row {
  return {
    id: ORDER_ID,
    version: 3,
    workspaceId: WORKSPACE_ID,
    orderNumber: 'ORD-000001',
    customerId: '5061728a-94a5-4fb6-80c7-d13829304152',
    conversationId: '6172839b-a5b6-40c7-91d8-e2493a415263',
    currency: 'INR',
    status: 'confirmed',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'courier',
    subtotalMinor: 100,
    discountMinor: 0,
    taxMinor: 5,
    shippingMinor: 0,
    totalMinor: 105,
    shipRecipientName: 'TEST-ONLY Recipient',
    shipPhone: '+12025550100',
    shipLine1: 'TEST-ONLY Address Line',
    shipLine2: null,
    shipCity: 'TEST-ONLY City',
    shipState: 'TEST-ONLY State',
    shipPostalCode: '999999',
    shipCountry: 'IN',
    notes: null,
    internalNote: null,
    createdByMemberId: MEMBER_ID,
    lineCount: 1,
    idempotencyKey: 'key-1',
    requestHash: 'a'.repeat(64),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

/** Builds one stored order line on the given variant. */
function itemRow(position: number, variantId: string, quantity: number): Row {
  return {
    id: lineId(position),
    orderId: ORDER_ID,
    workspaceId: WORKSPACE_ID,
    position,
    variantId,
    productName: 'Cotton kurta',
    variantLabel: 'M',
    sku: 'KUR-M',
    quantity,
    unitPriceMinor: 100,
    taxBasisPoints: 500,
    discountMinor: 0,
    grossMinor: 100,
    netMinor: 100,
    taxMinor: 5,
    totalMinor: 105,
    purchasePriceMinor: null,
  };
}

/** Builds one ledger row for a line. */
function movementRow(kind: string, position: number, variantId: string, quantity: number): Row {
  return { kind, orderItemId: lineId(position), variantId, quantity };
}

/** Fakes the Drizzle chain: every call returns the chain, and awaiting it yields the rows scripted for the table. */
function fakeDatabase(fixture: Fixture): { db: Database; recorded: Recorded } {
  const recorded: Recorded = { inserted: [], variantUpdates: [], orderUpdates: [], tables: [] };
  const order = fixture.order === undefined ? orderRow() : fixture.order;
  const rowsFor = (table: unknown): Row[] => {
    if (table === orders) return order ? [order] : [];
    if (table === orderItems) return fixture.items;
    if (table === stockMovements) return fixture.movements;
    if (table === workspaces) return [{ id: WORKSPACE_ID }];
    if (table === workspaceMembers) return fixture.member ?? [{ role: WorkspaceRole.AGENT }];
    if (table === productVariants) {
      return fixture.variants.map((variant) => ({
        ...variant,
        productId: `product-${variant.id}`,
      }));
    }
    if (table === products) {
      return fixture.variants.map((variant) => ({
        id: `product-${variant.id}`,
        status: variant.productStatus,
      }));
    }
    return [];
  };
  const chain = (table: unknown, kind: 'select' | 'insert' | 'update') => {
    let setValues: Row = {};
    const node: Record<string, unknown> = {
      from: (from: unknown) => {
        table = from;
        return node;
      },
      innerJoin: () => node,
      where: () => node,
      for: () => node,
      orderBy: () => node,
      returning: () => node,
      values: (rows: Row[]) => {
        recorded.inserted.push(...rows);
        return node;
      },
      set: (values: Row) => {
        setValues = values;
        return node;
      },
      then: (resolve: (rows: Row[]) => unknown) => {
        if (kind === 'update') {
          (table === orders ? recorded.orderUpdates : recorded.variantUpdates).push(setValues);
          return resolve(
            table === orders
              ? (fixture.updatedOrder ?? [orderRow({ ...order, status: 'cancelled' })])
              : []
          );
        }
        return resolve(kind === 'insert' ? [] : rowsFor(table));
      },
    };
    return node;
  };
  const tx = {
    select: () => chain(undefined, 'select'),
    selectDistinct: () => chain(undefined, 'select'),
    insert: (table: unknown) => chain(table, 'insert'),
    update: (table: unknown) => chain(table, 'update'),
  };
  const db = { transaction: async (run: (tx: unknown) => unknown) => run(tx) };
  return { db: db as unknown as Database, recorded };
}

/** A cancel request from a member who can place orders and read the inbox. */
function request(overrides: Partial<CancelOrderRequest> = {}): CancelOrderRequest {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: permissionsForRole(WorkspaceRole.AGENT),
    orderId: ORDER_ID,
    ...overrides,
  };
}

describe('cancelOrder', () => {
  const stock = (reserved: number, id = VARIANT_A) => ({
    id,
    onHand: 10,
    reserved,
    variantStatus: 'active',
    productStatus: 'active',
  });

  it('cancels a new order without any release or stock update', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'new' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [],
      variants: [],
    });
    const result = await cancelOrder(db, request());
    expect(result.replayed).toBe(false);
    expect(result.order.status).toBe('cancelled');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toHaveLength(1);
  });

  it('releases exactly the recorded reserve quantity per line and lowers reserved per variant', async () => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 3), itemRow(2, VARIANT_B, 2), itemRow(3, VARIANT_A, 1)],
      movements: [
        movementRow('reserve', 1, VARIANT_A, 3),
        movementRow('reserve', 2, VARIANT_B, 2),
        movementRow('reserve', 3, VARIANT_A, 1),
      ],
      variants: [stock(4), stock(2, VARIANT_B)],
    });
    const result = await cancelOrder(db, request());
    expect(result.replayed).toBe(false);
    expect(recorded.inserted).toEqual([
      expect.objectContaining({
        orderItemId: lineId(1),
        variantId: VARIANT_A,
        kind: 'release',
        quantity: 3,
        createdByMemberId: MEMBER_ID,
        workspaceId: WORKSPACE_ID,
      }),
      expect.objectContaining({ orderItemId: lineId(2), variantId: VARIANT_B, quantity: 2 }),
      expect.objectContaining({ orderItemId: lineId(3), variantId: VARIANT_A, quantity: 1 }),
    ]);
    expect(recorded.variantUpdates).toHaveLength(2);
  });

  it('still releases the stock of a variant archived after confirmation', async () => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [{ ...stock(2), variantStatus: 'archived' }],
    });
    expect((await cancelOrder(db, request())).order.status).toBe('cancelled');
    expect(recorded.inserted).toEqual([expect.objectContaining({ kind: 'release', quantity: 2 })]);
  });

  it('hides the linked conversation from a member without inbox.read', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ status: 'new' }),
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [],
      variants: [],
    });
    const result = await cancelOrder(db, request({ permissions: ['orders.create'] }));
    expect(result.order.conversationId).toBeNull();
  });

  it('refuses a member without orders.create before reading anything', async () => {
    const { db, recorded } = fakeDatabase({ items: [], movements: [], variants: [] });
    await expect(cancelOrder(db, request({ permissions: ['orders.read'] }))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['no active member row (removed, other workspace or inactive workspace)', []],
    ['a stored role that is not a workspace role', [{ role: 'viewer' }]],
  ])(
    'refuses %s before reading the order, on a first cancel or a replay',
    async (_label, member) => {
      const { db, recorded } = fakeDatabase({
        order: orderRow({ status: 'cancelled' }),
        items: [itemRow(1, VARIANT_A, 1)],
        movements: [
          movementRow('reserve', 1, VARIANT_A, 1),
          movementRow('release', 1, VARIANT_A, 1),
        ],
        variants: [stock(0)],
        member,
      });
      await expect(cancelOrder(db, request())).rejects.toMatchObject({ kind: 'forbidden' });
      expect(recorded.orderUpdates).toEqual([]);
      expect(recorded.inserted).toEqual([]);
      expect(recorded.tables).toEqual([]);
    }
  );

  it('refuses malformed actor ids without querying', async () => {
    const { db } = fakeDatabase({ items: [], movements: [], variants: [] });
    await expect(cancelOrder(db, request({ memberId: 'not-a-uuid' }))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await expect(cancelOrder(db, request({ workspaceId: 'not-a-uuid' }))).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('answers not found when the order is not in the workspace', async () => {
    const { db } = fakeDatabase({ order: null, items: [], movements: [], variants: [] });
    await expect(cancelOrder(db, request())).rejects.toMatchObject({ kind: 'not_found' });
  });

  it.each([
    ['packed', { status: 'confirmed', fulfilmentStatus: 'packed' }],
    ['shipped', { status: 'shipped', fulfilmentStatus: 'shipped' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(state),
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(1)],
    });
    await expect(cancelOrder(db, request())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order can no longer be cancelled.' },
    });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('replays a cancelled order whose reservations were released', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'cancelled' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 2)],
      variants: [],
    });
    const result = await cancelOrder(db, request());
    expect(result).toMatchObject({ replayed: true, order: { status: 'cancelled' } });
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it('replays a cancelled order that never held stock', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ status: 'cancelled' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [],
      variants: [],
    });
    expect((await cancelOrder(db, request())).replayed).toBe(true);
  });

  it.each([
    [
      'a cancelled order that still holds its reservation',
      'cancelled',
      [movementRow('reserve', 1, VARIANT_A, 2)],
    ],
    ['a confirmed order with no reservation', 'confirmed', []],
    ['a new order that holds a reservation', 'new', [movementRow('reserve', 1, VARIANT_A, 2)]],
    ['a release without its reserve', 'confirmed', [movementRow('release', 1, VARIANT_A, 2)]],
    [
      'an already released order that is not cancelled',
      'confirmed',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 2)],
    ],
    [
      'a release of another quantity',
      'cancelled',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 1)],
    ],
    [
      'a deducted line',
      'confirmed',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
    ],
    ['a reservation on another variant', 'confirmed', [movementRow('reserve', 1, VARIANT_B, 2)]],
    [
      'a reservation of another quantity than the line',
      'confirmed',
      [movementRow('reserve', 1, VARIANT_A, 1)],
    ],
    [
      'two reservations for one line',
      'confirmed',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('reserve', 1, VARIANT_A, 2)],
    ],
  ])('fails closed on %s', async (_label, status, movements) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements,
      variants: [stock(2)],
    });
    await expect(cancelOrder(db, request())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when only some lines hold a reservation', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1), itemRow(2, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(1)],
    });
    await expect(cancelOrder(db, request())).rejects.toThrow('order_ledger_inconsistent');
  });

  it('fails closed, writing nothing, when the reserved count cannot cover the reservation', async () => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 2), itemRow(2, VARIANT_B, 3)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('reserve', 2, VARIANT_B, 3)],
      variants: [stock(2), stock(1, VARIANT_B)],
    });
    await expect(cancelOrder(db, request())).rejects.toThrow('order_stock_corrupt');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('fails when a locked variant is missing', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [],
    });
    await expect(cancelOrder(db, request())).rejects.toThrow('order_variant_missing');
  });

  it('fails when the order changed state under the guarded update', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ status: 'new' }),
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [],
      variants: [],
      updatedOrder: [],
    });
    await expect(cancelOrder(db, request())).rejects.toThrow('order_state_changed');
  });

  it('never wraps a refusal it did not raise', async () => {
    const { db } = fakeDatabase({ order: null, items: [], movements: [], variants: [] });
    await expect(cancelOrder(db, request())).rejects.toBeInstanceOf(OrderRequestError);
  });
});
