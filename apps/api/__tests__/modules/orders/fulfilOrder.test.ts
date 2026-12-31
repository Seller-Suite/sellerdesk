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

import {
  deliverOrder,
  packOrder,
  processOrder,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../../../src/modules/orders/fulfilOrder';
import type { DeliverOrderRequest, ShipOrderRequest } from '../../../src/modules/orders/types';

const WORKSPACE_ID = '0b1c2d3e-4f50-4a61-8b72-9c83d4e5f607';
const ORDER_ID = '1c2d3e4f-5061-4b72-8c83-9d94e5f60718';
const MEMBER_ID = '2d3e4f50-6172-4c83-8d94-ae05f6071829';
const VARIANT_A = '3e4f5061-7283-4d94-8ea5-bf1607182930';
const VARIANT_B = '4f506172-8394-4ea5-8fb6-c02718293041';
/** The stored version every fixture order carries. */
const ORDER_VERSION = 5;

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
  /** The acting member's active-member row; omitted means an active agent, an empty list means no such member. */
  members?: Row[];
  /** What the guarded order update returns; an empty list means the state changed under the lock. */
  updatedOrder?: Row[];
  /** What each guarded variant update returns; an empty list means the row vanished. */
  variantRows?: Row[];
};
type Recorded = {
  inserted: Row[];
  variantUpdates: Row[];
  orderUpdates: Row[];
};

/** Builds a complete stored order row in the given state (processing and packed by default). */
function orderRow(overrides: Row = {}): Row {
  return {
    id: ORDER_ID,
    version: ORDER_VERSION,
    workspaceId: WORKSPACE_ID,
    orderNumber: 'ORD-000001',
    customerId: '5061728a-94a5-4fb6-80c7-d13829304152',
    conversationId: '6172839b-a5b6-40c7-91d8-e2493a415263',
    currency: 'INR',
    status: 'processing',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'packed',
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
  const recorded: Recorded = { inserted: [], variantUpdates: [], orderUpdates: [] };
  const order = fixture.order === undefined ? orderRow() : fixture.order;
  const rowsFor = (table: unknown): Row[] => {
    if (table === orders) return order ? [order] : [];
    if (table === orderItems) return fixture.items;
    if (table === stockMovements) return fixture.movements;
    if (table === workspaces) return [{ id: WORKSPACE_ID }];
    if (table === workspaceMembers) return fixture.members ?? [{ role: WorkspaceRole.AGENT }];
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
          if (table === orders) {
            recorded.orderUpdates.push(setValues);
            return resolve(
              fixture.updatedOrder ?? [
                orderRow({
                  ...order,
                  status: setValues.status,
                  fulfilmentStatus: setValues.fulfilmentStatus,
                }),
              ]
            );
          }
          recorded.variantUpdates.push(setValues);
          return resolve(fixture.variantRows ?? [{ id: VARIANT_A }]);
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

/** A ship request from a member who can place orders and read the inbox. */
function shipRequest(overrides: Partial<ShipOrderRequest> = {}): ShipOrderRequest {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: permissionsForRole(WorkspaceRole.AGENT),
    orderId: ORDER_ID,
    ...overrides,
  };
}

/** A pack or unpack request that carries the order version the caller last saw. */
function versionedRequest(
  overrides: Partial<ShipOrderRequest> = {},
  expectedVersion = ORDER_VERSION
): ShipOrderRequest & { expectedVersion: number } {
  return { ...shipRequest(overrides), expectedVersion };
}

/** A deliver request from the same member. */
function deliverRequest(overrides: Partial<DeliverOrderRequest> = {}): DeliverOrderRequest {
  return shipRequest(overrides);
}

const stock = (onHand: number, reserved: number, id = VARIANT_A) => ({
  id,
  onHand,
  reserved,
  variantStatus: 'active',
  productStatus: 'active',
});

describe('shipOrder', () => {
  it('deducts exactly the recorded reserve quantity per line and moves status and fulfilment together', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ lineCount: 3 }),
      items: [itemRow(1, VARIANT_A, 3), itemRow(2, VARIANT_B, 2), itemRow(3, VARIANT_A, 1)],
      movements: [
        movementRow('reserve', 1, VARIANT_A, 3),
        movementRow('reserve', 2, VARIANT_B, 2),
        movementRow('reserve', 3, VARIANT_A, 1),
      ],
      variants: [stock(10, 4), stock(10, 2, VARIANT_B)],
    });
    const result = await shipOrder(db, shipRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'shipped', fulfilmentStatus: 'shipped' });
    expect(recorded.inserted).toEqual([
      expect.objectContaining({
        orderItemId: lineId(1),
        variantId: VARIANT_A,
        kind: 'deduct',
        quantity: 3,
        createdByMemberId: MEMBER_ID,
        workspaceId: WORKSPACE_ID,
      }),
      expect.objectContaining({ orderItemId: lineId(2), variantId: VARIANT_B, quantity: 2 }),
      expect.objectContaining({ orderItemId: lineId(3), variantId: VARIANT_A, quantity: 1 }),
    ]);
    expect(recorded.variantUpdates).toHaveLength(2);
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'shipped', fulfilmentStatus: 'shipped' }),
    ]);
  });

  it('still ships a variant archived after confirmation', async () => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [{ ...stock(10, 2), variantStatus: 'archived' }],
    });
    expect((await shipOrder(db, shipRequest())).order.status).toBe('shipped');
    expect(recorded.inserted).toEqual([expect.objectContaining({ kind: 'deduct', quantity: 2 })]);
  });

  it('hides the linked conversation from a member without inbox.read', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
    });
    const result = await shipOrder(db, shipRequest({ permissions: ['orders.create'] }));
    expect(result.order.conversationId).toBeNull();
  });

  it('refuses a member without orders.create before reading anything', async () => {
    const { db, recorded } = fakeDatabase({ items: [], movements: [], variants: [] });
    await expect(
      shipOrder(db, shipRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses an actor who is not an active member of the workspace and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
      members: [],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toMatchObject({ kind: 'forbidden' });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('answers not found when the order is not in the workspace', async () => {
    const { db } = fakeDatabase({ order: null, items: [], movements: [], variants: [] });
    await expect(shipOrder(db, shipRequest())).rejects.toMatchObject({ kind: 'not_found' });
  });

  it.each([
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['confirmed and packed', { status: 'confirmed', fulfilmentStatus: 'packed' }],
    ['processing but unpacked', { status: 'processing', fulfilmentStatus: 'unfulfilled' }],
    ['returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(state),
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not ready to be shipped.' },
    });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('replays an already shipped order backed by a deducted ledger without writing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'shipped' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
      variants: [],
    });
    const result = await shipOrder(db, shipRequest());
    expect(result.replayed).toBe(true);
    expect(result.order.status).toBe('shipped');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses to replay a shipped order whose deduction is missing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'shipped' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.inserted).toEqual([]);
  });

  it.each([
    ['no reservation', [], 2],
    ['a reservation of another quantity', [movementRow('reserve', 1, VARIANT_A, 1)], 2],
    ['a reservation on another variant', [movementRow('reserve', 1, VARIANT_B, 2)], 2],
    [
      'two reservations',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('reserve', 1, VARIANT_A, 2)],
      2,
    ],
    [
      'a release beside the reservation',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 2)],
      2,
    ],
    [
      'a deduct of another quantity',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 1)],
      2,
    ],
    [
      'an already deducted line',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
      2,
    ],
    [
      'a restock row',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('restock', 1, VARIANT_A, 2)],
      2,
    ],
  ])('fails closed on %s and writes nothing', async (_label, movements, quantity) => {
    const { db, recorded } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, quantity as number)],
      movements: movements as Row[],
      variants: [stock(10, 4)],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when only some lines hold a reservation or only some are deducted', async () => {
    const half = fakeDatabase({
      order: orderRow({ lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 1), itemRow(2, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
    });
    await expect(shipOrder(half.db, shipRequest())).rejects.toThrow('order_ledger_inconsistent');
    const mixed = fakeDatabase({
      order: orderRow({ lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 1), itemRow(2, VARIANT_A, 1)],
      movements: [
        movementRow('reserve', 1, VARIANT_A, 1),
        movementRow('deduct', 1, VARIANT_A, 1),
        movementRow('reserve', 2, VARIANT_A, 1),
      ],
      variants: [stock(10, 1)],
    });
    await expect(shipOrder(mixed.db, shipRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(half.recorded.inserted).toEqual([]);
    expect(mixed.recorded.inserted).toEqual([]);
  });

  it('fails closed when the sealed line count does not match the lines read', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_lines_inconsistent');
    expect(recorded.inserted).toEqual([]);
  });

  it('fails closed when a variant’s reserved count cannot cover the recorded reservation', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 2), itemRow(2, VARIANT_B, 3)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('reserve', 2, VARIANT_B, 3)],
      variants: [stock(10, 2), stock(10, 1, VARIANT_B)],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_stock_corrupt');
  });

  it('fails closed when a locked variant row cannot be updated', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
      variantRows: [],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_stock_corrupt');
  });

  it('fails closed when the guarded order update finds the state changed', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
      updatedOrder: [],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_state_changed');
  });

  it('fails closed when a locked variant is missing', async () => {
    const { db } = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [],
    });
    await expect(shipOrder(db, shipRequest())).rejects.toThrow('order_variant_missing');
  });
});

describe('deliverOrder', () => {
  const shipped = { status: 'shipped', fulfilmentStatus: 'shipped' };
  const deducted = [
    movementRow('reserve', 1, VARIANT_A, 2),
    movementRow('deduct', 1, VARIANT_A, 2),
  ];

  it('moves a shipped order to delivered without any stock write', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(shipped),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: deducted,
      variants: [],
    });
    const result = await deliverOrder(db, deliverRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'delivered', fulfilmentStatus: 'delivered' });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'delivered', fulfilmentStatus: 'delivered' }),
    ]);
  });

  it('replays a delivered order backed by a deducted ledger without writing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'delivered', fulfilmentStatus: 'delivered' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: deducted,
      variants: [],
    });
    const result = await deliverOrder(db, deliverRequest());
    expect(result.replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses to replay a delivered order whose stock was never deducted', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ status: 'delivered', fulfilmentStatus: 'delivered' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [],
    });
    await expect(deliverOrder(db, deliverRequest())).rejects.toThrow('order_ledger_inconsistent');
  });

  it('refuses a shipped order whose stock was never deducted and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(shipped),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2)],
      variants: [],
    });
    await expect(deliverOrder(db, deliverRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['confirmed', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
    ['processing and packed', { status: 'processing', fulfilmentStatus: 'packed' }],
    ['returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(state),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: deducted,
      variants: [],
    });
    await expect(deliverOrder(db, deliverRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not ready to be marked delivered.' },
    });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses a member without orders.create, an inactive actor and a foreign order', async () => {
    const base = { items: [itemRow(1, VARIANT_A, 2)], movements: deducted, variants: [] };
    const denied = fakeDatabase({ ...base, order: orderRow(shipped) });
    await expect(
      deliverOrder(denied.db, deliverRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    const inactive = fakeDatabase({ ...base, order: orderRow(shipped), members: [] });
    await expect(deliverOrder(inactive.db, deliverRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    const foreign = fakeDatabase({ ...base, order: null });
    await expect(deliverOrder(foreign.db, deliverRequest())).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(inactive.recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when the guarded order update finds the state changed', async () => {
    const { db } = fakeDatabase({
      order: orderRow(shipped),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: deducted,
      variants: [],
      updatedOrder: [],
    });
    await expect(deliverOrder(db, deliverRequest())).rejects.toThrow('order_state_changed');
  });
});

describe('processOrder', () => {
  const confirmed = { status: 'confirmed', fulfilmentStatus: 'unfulfilled' };
  const reserved = [movementRow('reserve', 1, VARIANT_A, 2)];

  it('moves a confirmed order to processing and leaves fulfilment and stock alone', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(confirmed),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    const result = await processOrder(db, shipRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'unfulfilled' });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'processing', fulfilmentStatus: 'unfulfilled' }),
    ]);
  });

  it('keeps a packed fulfilment status when it moves a confirmed, packed order', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ status: 'confirmed', fulfilmentStatus: 'packed' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    const result = await processOrder(db, shipRequest());
    expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'packed' });
  });

  it('replays a processing order that still holds its reservation without writing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'processing', fulfilmentStatus: 'unfulfilled' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    const result = await processOrder(db, shipRequest());
    expect(result.replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses to replay a processing order whose reservation is missing or already deducted', async () => {
    const missing = fakeDatabase({
      order: orderRow({ status: 'processing', fulfilmentStatus: 'unfulfilled' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [],
      variants: [],
    });
    await expect(processOrder(missing.db, shipRequest())).rejects.toThrow(
      'order_ledger_inconsistent'
    );
    const spent = fakeDatabase({
      order: orderRow({ status: 'processing', fulfilmentStatus: 'unfulfilled' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
      variants: [],
    });
    await expect(processOrder(spent.db, shipRequest())).rejects.toThrow(
      'order_ledger_inconsistent'
    );
  });

  it('fails closed on a confirmed order that does not hold its reservation and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(confirmed),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [],
    });
    await expect(processOrder(db, shipRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['shipped', { status: 'shipped', fulfilmentStatus: 'shipped' }],
    ['processing but already shipped', { status: 'processing', fulfilmentStatus: 'shipped' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(state),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    await expect(processOrder(db, shipRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not ready to be processed.' },
    });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('refuses a member without orders.create, an inactive actor and a foreign order', async () => {
    const base = { items: [itemRow(1, VARIANT_A, 2)], movements: reserved, variants: [] };
    const denied = fakeDatabase({ ...base, order: orderRow(confirmed) });
    await expect(
      processOrder(denied.db, shipRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    const inactive = fakeDatabase({ ...base, order: orderRow(confirmed), members: [] });
    await expect(processOrder(inactive.db, shipRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    const foreign = fakeDatabase({ ...base, order: null });
    await expect(processOrder(foreign.db, shipRequest())).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(inactive.recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when the guarded order update finds the state changed', async () => {
    const { db } = fakeDatabase({
      order: orderRow(confirmed),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
      updatedOrder: [],
    });
    await expect(processOrder(db, shipRequest())).rejects.toThrow('order_state_changed');
  });
});

describe('packOrder', () => {
  const processing = { status: 'processing', fulfilmentStatus: 'unfulfilled' };
  const reserved = [movementRow('reserve', 1, VARIANT_A, 2)];

  it('moves fulfilment to packed, keeps the order processing and writes no stock', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(processing),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [stock(10, 2)],
    });
    const result = await packOrder(db, versionedRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'packed' });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'processing', fulfilmentStatus: 'packed' }),
    ]);
  });

  it('counts variants shared by several lines and still verifies each against its reserved count', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ ...processing, lineCount: 3 }),
      items: [itemRow(1, VARIANT_A, 3), itemRow(2, VARIANT_B, 2), itemRow(3, VARIANT_A, 1)],
      movements: [
        movementRow('reserve', 1, VARIANT_A, 3),
        movementRow('reserve', 2, VARIANT_B, 2),
        movementRow('reserve', 3, VARIANT_A, 1),
      ],
      variants: [stock(10, 4), stock(10, 2, VARIANT_B)],
    });
    expect((await packOrder(db, versionedRequest())).order.fulfilmentStatus).toBe('packed');
  });

  it('still packs a variant archived after confirmation and hides the conversation without inbox.read', async () => {
    const { db } = fakeDatabase({
      order: orderRow(processing),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [{ ...stock(10, 2), variantStatus: 'archived' }],
    });
    const result = await packOrder(db, versionedRequest({ permissions: ['orders.create'] }));
    expect(result.order.fulfilmentStatus).toBe('packed');
    expect(result.order.conversationId).toBeNull();
  });

  it('replays a packed processing order backed by an open reservation without writing', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'processing', fulfilmentStatus: 'packed' }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    const result = await packOrder(db, versionedRequest({}, ORDER_VERSION - 1));
    expect(result.replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it('refuses to replay a packed order whose reservation is missing, deducted or released', async () => {
    for (const movements of [
      [],
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 2)],
    ]) {
      const { db } = fakeDatabase({
        order: orderRow({ status: 'processing', fulfilmentStatus: 'packed' }),
        items: [itemRow(1, VARIANT_A, 2)],
        movements,
        variants: [],
      });
      await expect(packOrder(db, versionedRequest({}, ORDER_VERSION - 1))).rejects.toThrow(
        'order_ledger_inconsistent'
      );
    }
  });

  it.each([
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['confirmed', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
    ['confirmed and packed', { status: 'confirmed', fulfilmentStatus: 'packed' }],
    ['processing but already shipped', { status: 'processing', fulfilmentStatus: 'shipped' }],
    ['shipped', { status: 'shipped', fulfilmentStatus: 'shipped' }],
    ['returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(state),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [stock(10, 2)],
    });
    await expect(packOrder(db, versionedRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not ready to be packed.' },
    });
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it.each([
    ['no reservation', []],
    ['a reservation of another quantity', [movementRow('reserve', 1, VARIANT_A, 1)]],
    ['a reservation on another variant', [movementRow('reserve', 1, VARIANT_B, 2)]],
    [
      'a deduct beside the reservation',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 2)],
    ],
    [
      'a release beside the reservation',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('release', 1, VARIANT_A, 2)],
    ],
  ])('fails closed on %s and writes nothing', async (_label, movements) => {
    const { db, recorded } = fakeDatabase({
      order: orderRow(processing),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: movements as Row[],
      variants: [stock(10, 2)],
    });
    await expect(packOrder(db, versionedRequest())).rejects.toThrow('order_ledger_inconsistent');
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it('fails closed when only some lines hold a reservation', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ ...processing, lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 1), itemRow(2, VARIANT_A, 1)],
      movements: [movementRow('reserve', 1, VARIANT_A, 1)],
      variants: [stock(10, 1)],
    });
    await expect(packOrder(db, versionedRequest())).rejects.toThrow('order_ledger_inconsistent');
  });

  it('fails closed when a variant’s reserved count cannot cover the reservations of the lines', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ ...processing, lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 2), itemRow(2, VARIANT_A, 3)],
      movements: [movementRow('reserve', 1, VARIANT_A, 2), movementRow('reserve', 2, VARIANT_A, 3)],
      variants: [stock(10, 4)],
    });
    await expect(packOrder(db, versionedRequest())).rejects.toThrow('order_stock_corrupt');
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when a locked variant is missing or the sealed line count is wrong', async () => {
    const missing = fakeDatabase({
      order: orderRow(processing),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [],
    });
    await expect(packOrder(missing.db, versionedRequest())).rejects.toThrow(
      'order_variant_missing'
    );
    const sealed = fakeDatabase({
      order: orderRow({ ...processing, lineCount: 2 }),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [stock(10, 2)],
    });
    await expect(packOrder(sealed.db, versionedRequest())).rejects.toThrow(
      'order_lines_inconsistent'
    );
  });

  it('refuses a member without orders.create, an inactive actor and a foreign order', async () => {
    const base = {
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [stock(10, 2)],
    };
    const denied = fakeDatabase({ ...base, order: orderRow(processing) });
    await expect(
      packOrder(denied.db, versionedRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    const inactive = fakeDatabase({ ...base, order: orderRow(processing), members: [] });
    await expect(packOrder(inactive.db, versionedRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    const foreign = fakeDatabase({ ...base, order: null });
    await expect(packOrder(foreign.db, versionedRequest())).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(inactive.recorded.orderUpdates).toEqual([]);
  });

  it('fails closed when the guarded order update finds the state changed', async () => {
    const { db } = fakeDatabase({
      order: orderRow(processing),
      items: [itemRow(1, VARIANT_A, 2)],
      movements: reserved,
      variants: [stock(10, 2)],
      updatedOrder: [],
    });
    await expect(packOrder(db, versionedRequest())).rejects.toThrow('order_state_changed');
  });
});

describe('unpackOrder', () => {
  const packed = { status: 'processing', fulfilmentStatus: 'packed' };
  const unpacked = { status: 'processing', fulfilmentStatus: 'unfulfilled' };
  const reserved = [movementRow('reserve', 1, VARIANT_A, 2)];
  const base = { items: [itemRow(1, VARIANT_A, 2)], variants: [stock(10, 2)] };

  it('moves fulfilment back to unfulfilled, keeps the order processing and writes no stock', async () => {
    const { db, recorded } = fakeDatabase({
      ...base,
      order: orderRow(packed),
      movements: reserved,
    });
    const result = await unpackOrder(db, versionedRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'unfulfilled' });
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'processing', fulfilmentStatus: 'unfulfilled' }),
    ]);
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
  });

  it('replays an unpacked processing order after re-verifying the ledger and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({
      ...base,
      order: orderRow(unpacked),
      movements: reserved,
    });
    const result = await unpackOrder(db, versionedRequest({}, ORDER_VERSION - 1));
    expect(result.replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it.each([
    ['confirmed and packed', { status: 'confirmed', fulfilmentStatus: 'packed' }],
    ['confirmed', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['shipped', { status: 'shipped', fulfilmentStatus: 'shipped' }],
    ['returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({ ...base, order: orderRow(state), movements: reserved });
    await expect(unpackOrder(db, versionedRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not packed, so it cannot be unpacked.' },
    });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['no reservation', []],
    ['an already deducted line', [...reserved, movementRow('deduct', 1, VARIANT_A, 2)]],
    ['a released line', [...reserved, movementRow('release', 1, VARIANT_A, 2)]],
    ['a reservation of another quantity', [movementRow('reserve', 1, VARIANT_A, 1)]],
    ['a reservation on another variant', [movementRow('reserve', 1, VARIANT_B, 2)]],
  ])('fails closed on a packed order with %s, and on a replay of it', async (_label, movements) => {
    for (const state of [packed, unpacked]) {
      const { db, recorded } = fakeDatabase({ ...base, order: orderRow(state), movements });
      const replay = state === unpacked;
      await expect(
        unpackOrder(db, versionedRequest({}, replay ? ORDER_VERSION - 1 : ORDER_VERSION))
      ).rejects.toThrow('order_ledger_inconsistent');
      expect(recorded.orderUpdates).toEqual([]);
    }
  });

  it('fails closed when the sealed line count is wrong or the guarded update finds the state changed', async () => {
    const sealed = fakeDatabase({
      ...base,
      order: orderRow({ ...packed, lineCount: 2 }),
      movements: reserved,
    });
    await expect(unpackOrder(sealed.db, versionedRequest())).rejects.toThrow(
      'order_lines_inconsistent'
    );
    const changed = fakeDatabase({
      ...base,
      order: orderRow(packed),
      movements: reserved,
      updatedOrder: [],
    });
    await expect(unpackOrder(changed.db, versionedRequest())).rejects.toThrow(
      'order_state_changed'
    );
  });

  it('refuses a member without orders.create, an inactive actor and a foreign order, even on a replay', async () => {
    const denied = fakeDatabase({ ...base, order: orderRow(packed), movements: reserved });
    await expect(
      unpackOrder(denied.db, versionedRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    for (const state of [packed, unpacked]) {
      const inactive = fakeDatabase({
        ...base,
        order: orderRow(state),
        movements: reserved,
        members: [],
      });
      await expect(unpackOrder(inactive.db, versionedRequest())).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(inactive.recorded.orderUpdates).toEqual([]);
    }
    const foreign = fakeDatabase({ ...base, order: null, movements: reserved });
    await expect(unpackOrder(foreign.db, versionedRequest())).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});

describe('returnOrderToOrigin', () => {
  const shipped = { status: 'shipped', fulfilmentStatus: 'shipped' };
  const returned = { status: 'shipped', fulfilmentStatus: 'rto' };
  const deducted = [
    movementRow('reserve', 1, VARIANT_A, 2),
    movementRow('deduct', 1, VARIANT_A, 2),
  ];
  const base = { items: [itemRow(1, VARIANT_A, 2)], variants: [stock(8, 0)] };

  it('marks the parcel rto, keeps the order shipped and writes no stock, payment or return state', async () => {
    const { db, recorded } = fakeDatabase({
      ...base,
      order: orderRow(shipped),
      movements: deducted,
    });
    const result = await returnOrderToOrigin(db, shipRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({
      status: 'shipped',
      fulfilmentStatus: 'rto',
      returnStatus: 'none',
      paymentStatus: 'unpaid',
    });
    expect(recorded.orderUpdates).toEqual([
      expect.objectContaining({ status: 'shipped', fulfilmentStatus: 'rto' }),
    ]);
    expect(recorded.orderUpdates[0]).not.toHaveProperty('returnStatus');
    expect(recorded.orderUpdates[0]).not.toHaveProperty('paymentStatus');
    expect(recorded.inserted).toEqual([]);
    expect(recorded.variantUpdates).toEqual([]);
  });

  it('replays an rto order after re-verifying the deducted ledger and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({
      ...base,
      order: orderRow(returned),
      movements: deducted,
    });
    const result = await returnOrderToOrigin(db, shipRequest());
    expect(result.replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it.each([
    ['new', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
    ['confirmed', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
    ['processing and packed', { status: 'processing', fulfilmentStatus: 'packed' }],
    ['processing but already shipped', { status: 'processing', fulfilmentStatus: 'shipped' }],
    ['delivered', { status: 'delivered', fulfilmentStatus: 'delivered' }],
    ['cancelled', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ['returned', { status: 'returned', fulfilmentStatus: 'rto', returnStatus: 'received' }],
  ])('refuses a %s order on the status field and writes nothing', async (_label, state) => {
    const { db, recorded } = fakeDatabase({ ...base, order: orderRow(state), movements: deducted });
    await expect(returnOrderToOrigin(db, shipRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { status: 'This order is not shipped, so it cannot be returned to origin.' },
    });
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['only a reservation', [movementRow('reserve', 1, VARIANT_A, 2)]],
    ['no movements', []],
    [
      'a deduction of another quantity',
      [movementRow('reserve', 1, VARIANT_A, 2), movementRow('deduct', 1, VARIANT_A, 1)],
    ],
    ['a restock row', [...deducted, movementRow('restock', 1, VARIANT_A, 2)]],
    ['a release row', [...deducted, movementRow('release', 1, VARIANT_A, 2)]],
  ])(
    'fails closed on a shipped order with %s, and on a replay of it',
    async (_label, movements) => {
      for (const state of [shipped, returned]) {
        const { db, recorded } = fakeDatabase({ ...base, order: orderRow(state), movements });
        await expect(returnOrderToOrigin(db, shipRequest())).rejects.toThrow(
          'order_ledger_inconsistent'
        );
        expect(recorded.orderUpdates).toEqual([]);
      }
    }
  );

  it('fails closed on a half-deducted order and when the guarded update finds the state changed', async () => {
    const half = fakeDatabase({
      items: [itemRow(1, VARIANT_A, 2), itemRow(2, VARIANT_A, 1)],
      variants: [stock(8, 0)],
      order: orderRow({ ...shipped, lineCount: 2 }),
      movements: [...deducted, movementRow('reserve', 2, VARIANT_A, 1)],
    });
    await expect(returnOrderToOrigin(half.db, shipRequest())).rejects.toThrow(
      'order_ledger_inconsistent'
    );
    const changed = fakeDatabase({
      ...base,
      order: orderRow(shipped),
      movements: deducted,
      updatedOrder: [],
    });
    await expect(returnOrderToOrigin(changed.db, shipRequest())).rejects.toThrow(
      'order_state_changed'
    );
  });

  it('refuses a member without orders.create, an inactive actor and a foreign order, even on a replay', async () => {
    const denied = fakeDatabase({ ...base, order: orderRow(shipped), movements: deducted });
    await expect(
      returnOrderToOrigin(denied.db, shipRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    for (const state of [shipped, returned]) {
      const inactive = fakeDatabase({
        ...base,
        order: orderRow(state),
        movements: deducted,
        members: [],
      });
      await expect(returnOrderToOrigin(inactive.db, shipRequest())).rejects.toMatchObject({
        kind: 'forbidden',
      });
    }
    const foreign = fakeDatabase({ ...base, order: null, movements: deducted });
    await expect(returnOrderToOrigin(foreign.db, shipRequest())).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});

describe.each([
  [
    'packOrder',
    packOrder,
    { status: 'processing', fulfilmentStatus: 'unfulfilled' },
    { status: 'processing', fulfilmentStatus: 'packed' },
  ],
  [
    'unpackOrder',
    unpackOrder,
    { status: 'processing', fulfilmentStatus: 'packed' },
    { status: 'processing', fulfilmentStatus: 'unfulfilled' },
  ],
] as const)('%s version precondition', (_name, step, source, target) => {
  const reserved = [movementRow('reserve', 1, VARIANT_A, 2)];
  const base = { items: [itemRow(1, VARIANT_A, 2)], movements: reserved, variants: [stock(10, 2)] };

  it('applies the first move only at exactly the expected version', async () => {
    const { db, recorded } = fakeDatabase({ ...base, order: orderRow(source) });
    const result = await step(db, versionedRequest({}, ORDER_VERSION));
    expect(result.replayed).toBe(false);
    expect(recorded.orderUpdates).toHaveLength(1);
  });

  it.each([
    ['older', ORDER_VERSION - 1],
    ['much older', 1],
    ['newer', ORDER_VERSION + 1],
  ])(
    'refuses a first move at a %s expected version with a stale conflict and writes nothing',
    async (_label, expected) => {
      const { db, recorded } = fakeDatabase({ ...base, order: orderRow(source) });
      await expect(step(db, versionedRequest({}, expected))).rejects.toMatchObject({
        kind: 'version_conflict',
      });
      expect(recorded.orderUpdates).toEqual([]);
      expect(recorded.inserted).toEqual([]);
    }
  );

  it('replays the target state only at the expected version plus one', async () => {
    const { db, recorded } = fakeDatabase({ ...base, order: orderRow(target) });
    expect((await step(db, versionedRequest({}, ORDER_VERSION - 1))).replayed).toBe(true);
    expect(recorded.orderUpdates).toEqual([]);
  });

  it.each([
    ['the current version', ORDER_VERSION],
    ['an older version, as a delayed retry of an earlier move would send', ORDER_VERSION - 2],
    ['a newer version', ORDER_VERSION + 1],
  ])(
    'answers a target state with %s as a stale conflict, never a silent replay',
    async (_label, expected) => {
      const { db, recorded } = fakeDatabase({ ...base, order: orderRow(target) });
      await expect(step(db, versionedRequest({}, expected))).rejects.toMatchObject({
        kind: 'version_conflict',
      });
      expect(recorded.orderUpdates).toEqual([]);
    }
  );

  it('checks the version before the state and the ledger, so a stale request is always a conflict', async () => {
    for (const state of [
      { status: 'shipped', fulfilmentStatus: 'shipped' },
      { status: 'cancelled', fulfilmentStatus: 'unfulfilled' },
      source,
    ]) {
      const { db } = fakeDatabase({ ...base, movements: [], order: orderRow(state) });
      await expect(step(db, versionedRequest({}, ORDER_VERSION - 3))).rejects.toMatchObject({
        kind: 'version_conflict',
      });
    }
  });

  it('keeps refusing a wrong state at the right version with 422, and a ledger fault with 500', async () => {
    const shipped = fakeDatabase({
      ...base,
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'shipped' }),
    });
    await expect(step(shipped.db, versionedRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    const faulty = fakeDatabase({ ...base, movements: [], order: orderRow(source) });
    await expect(step(faulty.db, versionedRequest())).rejects.toThrow('order_ledger_inconsistent');
  });
});
