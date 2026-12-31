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

import { deliverOrder, returnOrderToOrigin } from '../../../src/modules/orders/fulfilOrder';
import { restockReturn } from '../../../src/modules/orders/restockReturn';
import { approveReturn } from '../../../src/modules/orders/returnOrder';
import type { RestockReturnRequest } from '../../../src/modules/orders/types';

const WORKSPACE_ID = '0b1c2d3e-4f50-4a61-8b72-9c83d4e5f607';
const ORDER_ID = '1c2d3e4f-5061-4b72-8c83-9d94e5f60718';
const MEMBER_ID = '2d3e4f50-6172-4c83-8d94-ae05f6071829';
const VARIANT_A = '3e4f5061-7283-4d94-8ea5-bf1607182930';
const VARIANT_B = '4f506172-8394-4ea5-8fb6-c02718293041';
const LINE_1 = '7283949a-b5c6-4d07-8e18-f2503a4b0010';
const LINE_2 = '7283949a-b5c6-4d07-8e18-f2503a4b0020';
const FOREIGN_LINE = '7283949a-b5c6-4d07-8e18-f2503a4b0099';

type Row = Record<string, unknown>;
type Fixture = {
  order?: Row | null;
  items?: Row[];
  movements?: Row[];
  members?: Row[];
  /** The variants the service is expected to lock (the fake returns exactly these); both by default. */
  locked?: string[];
};
type Recorded = { inserted: Row[]; variantUpdates: Row[]; orderUpdates: Row[] };

/** Builds a stored order row: delivered with a received return by default. */
function orderRow(overrides: Row = {}): Row {
  return {
    id: ORDER_ID,
    version: 9,
    workspaceId: WORKSPACE_ID,
    orderNumber: 'ORD-000001',
    customerId: '5061728a-94a5-4fb6-80c7-d13829304152',
    conversationId: null,
    currency: 'INR',
    status: 'delivered',
    paymentStatus: 'partially_paid',
    fulfilmentStatus: 'delivered',
    returnStatus: 'received',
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
    lineCount: 2,
    idempotencyKey: 'key-1',
    requestHash: 'a'.repeat(64),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

/** Builds one stored order line on the given variant. */
function itemRow(id: string, position: number, variantId: string, quantity: number): Row {
  return {
    id,
    orderId: ORDER_ID,
    workspaceId: WORKSPACE_ID,
    position,
    variantId,
    productName: 'TEST-ONLY Product',
    variantLabel: 'M',
    sku: 'TEST-M',
    quantity,
    unitPriceMinor: 50,
    taxBasisPoints: 500,
    discountMinor: 0,
    grossMinor: 50,
    netMinor: 50,
    taxMinor: 2,
    totalMinor: 52,
    purchasePriceMinor: null,
  };
}

/** One ledger row for a line. */
function movement(
  kind: string,
  lineId: string,
  variantId: string,
  quantity: number,
  extra: Row = {}
): Row {
  return { kind, orderItemId: lineId, variantId, quantity, inspected: false, ...extra };
}

const ITEMS = [itemRow(LINE_1, 1, VARIANT_A, 4), itemRow(LINE_2, 2, VARIANT_B, 2)];
const DEDUCTED = [
  movement('reserve', LINE_1, VARIANT_A, 4),
  movement('deduct', LINE_1, VARIANT_A, 4),
  movement('reserve', LINE_2, VARIANT_B, 2),
  movement('deduct', LINE_2, VARIANT_B, 2),
];
const RESTOCK_1 = movement('restock', LINE_1, VARIANT_A, 3, { inspected: true });

/** Fakes the Drizzle chain: awaiting it yields the rows scripted for the table, and writes are recorded. */
function fakeDatabase(fixture: Fixture): { db: Database; recorded: Recorded } {
  const recorded: Recorded = { inserted: [], variantUpdates: [], orderUpdates: [] };
  const order = fixture.order === undefined ? orderRow() : fixture.order;
  const variants = [
    { id: VARIANT_A, onHand: 6, reserved: 0, variantStatus: 'active' },
    { id: VARIANT_B, onHand: 3, reserved: 0, variantStatus: 'archived' },
  ].filter((variant) => (fixture.locked ?? [VARIANT_A, VARIANT_B]).includes(variant.id));
  const rowsFor = (table: unknown): Row[] => {
    if (table === orders) return order ? [order] : [];
    if (table === orderItems) return fixture.items ?? ITEMS;
    if (table === stockMovements) return fixture.movements ?? DEDUCTED;
    if (table === workspaces) return [{ id: WORKSPACE_ID }];
    if (table === workspaceMembers) return fixture.members ?? [{ role: WorkspaceRole.AGENT }];
    if (table === productVariants) {
      return variants.map((variant) => ({ ...variant, productId: `product-${variant.id}` }));
    }
    if (table === products) {
      return variants.map((variant) => ({ id: `product-${variant.id}`, status: 'active' }));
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
            return resolve([orderRow({ ...order, ...setValues })]);
          }
          recorded.variantUpdates.push(setValues);
          return resolve([{ id: VARIANT_A }]);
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

/** A restock request from a member who can place orders. */
function restockRequest(
  lines: RestockReturnRequest['lines'],
  overrides: Partial<RestockReturnRequest> = {}
): RestockReturnRequest {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: permissionsForRole(WorkspaceRole.AGENT),
    orderId: ORDER_ID,
    lines,
    ...overrides,
  };
}

const noWrites = (recorded: Recorded) => {
  expect(recorded.inserted).toEqual([]);
  expect(recorded.variantUpdates).toEqual([]);
  expect(recorded.orderUpdates).toEqual([]);
};

describe('restockReturn', () => {
  it('restocks a whole line and a partial line, writing only restock rows and on-hand, never reserved or the order', async () => {
    const { db, recorded } = fakeDatabase({});
    const result = await restockReturn(
      db,
      restockRequest([
        { orderItemId: LINE_1, quantity: 4 },
        { orderItemId: LINE_2, quantity: 1 },
      ])
    );
    expect(result.replayed).toBe(false);
    expect(result.restocked).toEqual([
      { orderItemId: LINE_1, quantity: 4 },
      { orderItemId: LINE_2, quantity: 1 },
    ]);
    expect(result.order).toMatchObject({ status: 'delivered', returnStatus: 'received' });
    expect(recorded.inserted).toEqual([
      expect.objectContaining({
        kind: 'restock',
        orderItemId: LINE_1,
        variantId: VARIANT_A,
        quantity: 4,
        inspected: true,
        createdByMemberId: MEMBER_ID,
        workspaceId: WORKSPACE_ID,
      }),
      expect.objectContaining({
        kind: 'restock',
        orderItemId: LINE_2,
        variantId: VARIANT_B,
        quantity: 1,
      }),
    ]);
    expect(recorded.variantUpdates).toHaveLength(2);
    for (const update of recorded.variantUpdates) {
      expect(Object.keys(update).sort()).toEqual(['onHand', 'updatedAt', 'version']);
    }
    expect(recorded.orderUpdates).toEqual([]);
  });

  it('restocks an rto parcel the same way', async () => {
    const { db, recorded } = fakeDatabase({
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'rto' }),
      locked: [VARIANT_A],
    });
    const result = await restockReturn(db, restockRequest([{ orderItemId: LINE_1, quantity: 1 }]));
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({ status: 'shipped', returnStatus: 'received' });
    expect(recorded.inserted).toHaveLength(1);
  });

  it('adds only the lines not yet restocked and replays the identical ones', async () => {
    const { db, recorded } = fakeDatabase({
      movements: [...DEDUCTED, RESTOCK_1],
      locked: [VARIANT_B],
    });
    const result = await restockReturn(
      db,
      restockRequest([
        { orderItemId: LINE_1, quantity: 3 },
        { orderItemId: LINE_2, quantity: 2 },
      ])
    );
    expect(result.replayed).toBe(false);
    expect(recorded.inserted).toEqual([
      expect.objectContaining({ orderItemId: LINE_2, quantity: 2 }),
    ]);
  });

  it.each(['received', 'closed'])(
    'replays an identical restock on a %s return writing nothing',
    async (returnStatus) => {
      const { db, recorded } = fakeDatabase({
        order: orderRow({ returnStatus }),
        movements: [...DEDUCTED, RESTOCK_1],
      });
      const result = await restockReturn(
        db,
        restockRequest([{ orderItemId: LINE_1, quantity: 3 }])
      );
      expect(result).toMatchObject({
        replayed: true,
        restocked: [{ orderItemId: LINE_1, quantity: 3 }],
      });
      noWrites(recorded);
    }
  );

  it('rejects a retry with another quantity for a restocked line and writes nothing', async () => {
    const { db, recorded } = fakeDatabase({ movements: [...DEDUCTED, RESTOCK_1] });
    await expect(
      restockReturn(
        db,
        restockRequest([
          { orderItemId: LINE_2, quantity: 1 },
          { orderItemId: LINE_1, quantity: 2 },
        ])
      )
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    noWrites(recorded);
  });

  it('refuses over-restock, a line of another order and a zero quantity before writing', async () => {
    for (const lines of [
      [{ orderItemId: LINE_1, quantity: 5 }],
      [{ orderItemId: LINE_2, quantity: 3 }],
      [{ orderItemId: FOREIGN_LINE, quantity: 1 }],
      [{ orderItemId: LINE_1, quantity: 0 }],
    ]) {
      const { db, recorded } = fakeDatabase({});
      await expect(restockReturn(db, restockRequest(lines))).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { lines: expect.any(String) },
      });
      noWrites(recorded);
    }
  });

  it.each(['none', 'requested', 'approved', 'rejected'])(
    'refuses a new restock while the return is %s',
    async (returnStatus) => {
      const { db, recorded } = fakeDatabase({ order: orderRow({ returnStatus }) });
      await expect(
        restockReturn(db, restockRequest([{ orderItemId: LINE_1, quantity: 1 }]))
      ).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { returnStatus: expect.any(String) },
      });
      noWrites(recorded);
    }
  );

  it('refuses a new restock once the return is closed, since closing without restock is final', async () => {
    const { db, recorded } = fakeDatabase({ order: orderRow({ returnStatus: 'closed' }) });
    await expect(
      restockReturn(db, restockRequest([{ orderItemId: LINE_1, quantity: 1 }]))
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    noWrites(recorded);
  });

  it('fails closed on a corrupt ledger, new restock or replay, and never forgives it', async () => {
    const faults: Row[][] = [
      DEDUCTED.slice(0, 1),
      [...DEDUCTED, movement('release', LINE_1, VARIANT_A, 4)],
      [...DEDUCTED, movement('restock', LINE_1, VARIANT_A, 5, { inspected: true })],
      [...DEDUCTED, movement('restock', LINE_1, VARIANT_A, 2, { inspected: false })],
      [...DEDUCTED, movement('restock', LINE_1, VARIANT_B, 2, { inspected: true })],
      [
        ...DEDUCTED.filter((row) => !(row.kind === 'deduct' && row.orderItemId === LINE_1)),
        movement('restock', LINE_1, VARIANT_A, 1, { inspected: true }),
      ],
      [...DEDUCTED, RESTOCK_1, RESTOCK_1],
      [],
    ];
    for (const movements of faults) {
      for (const lines of [
        [{ orderItemId: LINE_2, quantity: 1 }],
        [{ orderItemId: LINE_1, quantity: 3 }],
      ]) {
        const { db, recorded } = fakeDatabase({ movements });
        await expect(restockReturn(db, restockRequest(lines))).rejects.toThrow(
          'order_ledger_inconsistent'
        );
        noWrites(recorded);
      }
    }
  });

  it('refuses a replay on an order whose return was never received (restock rows without a received return)', async () => {
    const { db } = fakeDatabase({
      order: orderRow({ returnStatus: 'approved' }),
      movements: [...DEDUCTED, RESTOCK_1],
    });
    await expect(
      restockReturn(db, restockRequest([{ orderItemId: LINE_1, quantity: 3 }]))
    ).rejects.toThrow('order_ledger_inconsistent');
  });

  it('refuses a caller without orders.create, a non-member and a missing order', async () => {
    const lines = [{ orderItemId: LINE_1, quantity: 1 }];
    await expect(
      restockReturn(fakeDatabase({}).db, restockRequest(lines, { permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      restockReturn(fakeDatabase({ members: [] }).db, restockRequest(lines))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      restockReturn(fakeDatabase({ order: null }).db, restockRequest(lines))
    ).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('ledger validation after a restock', () => {
  const stepRequest = {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: permissionsForRole(WorkspaceRole.AGENT),
    orderId: ORDER_ID,
  };
  const restocked = [...DEDUCTED, RESTOCK_1];

  it('keeps the earlier return steps and the deliver and rto replays safe after a valid restock', async () => {
    const delivered = fakeDatabase({ movements: restocked });
    expect((await deliverOrder(delivered.db, stepRequest)).replayed).toBe(true);
    const returned = fakeDatabase({
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'rto' }),
      movements: restocked,
    });
    expect((await returnOrderToOrigin(returned.db, stepRequest)).replayed).toBe(true);
    const approved = fakeDatabase({
      order: orderRow({ returnStatus: 'approved' }),
      movements: restocked,
    });
    await expect(approveReturn(approved.db, stepRequest)).resolves.toMatchObject({
      replayed: true,
    });
    for (const { recorded } of [delivered, returned, approved]) {
      noWrites(recorded);
    }
  });

  it('does not forgive a restock row on a first deliver or return-to-origin move', async () => {
    const shipped = fakeDatabase({
      order: orderRow({ status: 'shipped', fulfilmentStatus: 'shipped', returnStatus: 'none' }),
      movements: restocked,
    });
    await expect(deliverOrder(shipped.db, stepRequest)).rejects.toThrow(
      'order_ledger_inconsistent'
    );
    await expect(returnOrderToOrigin(shipped.db, stepRequest)).rejects.toThrow(
      'order_ledger_inconsistent'
    );
    noWrites(shipped.recorded);
  });
});
