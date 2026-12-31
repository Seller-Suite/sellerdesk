import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import {
  orderItems,
  orders,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';

import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from '../../../src/modules/orders/returnOrder';
import type { ReturnStepRequest } from '../../../src/modules/orders/types';

const WORKSPACE_ID = '0b1c2d3e-4f50-4a61-8b72-9c83d4e5f607';
const ORDER_ID = '1c2d3e4f-5061-4b72-8c83-9d94e5f60718';
const MEMBER_ID = '2d3e4f50-6172-4c83-8d94-ae05f6071829';
const VARIANT_ID = '3e4f5061-7283-4d94-8ea5-bf1607182930';
const LINE_ID = '7283949a-b5c6-4d07-8e18-f2503a4b0010';

type Row = Record<string, unknown>;
type Fixture = {
  order?: Row | null;
  movements?: Row[];
  /** The acting member's rows; omitted means an active agent, an empty list means no such member. */
  members?: Row[];
  /** What the guarded order update returns; an empty list means the state changed under the lock. */
  updatedOrder?: Row[];
};
type Recorded = { inserted: Row[]; orderUpdates: Row[]; otherUpdates: number };

const DEDUCTED = [
  { kind: 'reserve', orderItemId: LINE_ID, variantId: VARIANT_ID, quantity: 2 },
  { kind: 'deduct', orderItemId: LINE_ID, variantId: VARIANT_ID, quantity: 2 },
];

/** Builds a stored order row: delivered with no return by default. */
function orderRow(overrides: Row = {}): Row {
  return {
    id: ORDER_ID,
    version: 7,
    workspaceId: WORKSPACE_ID,
    orderNumber: 'ORD-000001',
    customerId: '5061728a-94a5-4fb6-80c7-d13829304152',
    conversationId: null,
    currency: 'INR',
    status: 'delivered',
    paymentStatus: 'partially_paid',
    fulfilmentStatus: 'delivered',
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

/** The order's single stored line. */
const LINE: Row = {
  id: LINE_ID,
  orderId: ORDER_ID,
  workspaceId: WORKSPACE_ID,
  position: 1,
  variantId: VARIANT_ID,
  productName: 'TEST-ONLY Product',
  variantLabel: 'M',
  sku: 'TEST-M',
  quantity: 2,
  unitPriceMinor: 50,
  taxBasisPoints: 500,
  discountMinor: 0,
  grossMinor: 100,
  netMinor: 100,
  taxMinor: 5,
  totalMinor: 105,
  purchasePriceMinor: null,
};

/** Fakes the Drizzle chain: awaiting it yields the rows scripted for the table, and writes are recorded. */
function fakeDatabase(fixture: Fixture): { db: Database; recorded: Recorded } {
  const recorded: Recorded = { inserted: [], orderUpdates: [], otherUpdates: 0 };
  const order = fixture.order === undefined ? orderRow() : fixture.order;
  const rowsFor = (table: unknown): Row[] => {
    if (table === orders) return order ? [order] : [];
    if (table === orderItems) return [LINE];
    if (table === stockMovements) return fixture.movements ?? DEDUCTED;
    if (table === workspaces) return [{ id: WORKSPACE_ID }];
    if (table === workspaceMembers) return fixture.members ?? [{ role: WorkspaceRole.AGENT }];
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
          if (table !== orders) {
            recorded.otherUpdates += 1;
            return resolve([]);
          }
          recorded.orderUpdates.push(setValues);
          return resolve(
            fixture.updatedOrder ?? [orderRow({ ...order, returnStatus: setValues.returnStatus })]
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

/** A return-step request from a member who can place orders. */
function stepRequest(overrides: Partial<ReturnStepRequest> = {}): ReturnStepRequest {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: permissionsForRole(WorkspaceRole.AGENT),
    orderId: ORDER_ID,
    ...overrides,
  };
}

const STEPS = [
  { name: 'requestReturn', run: requestReturn, from: 'none', to: 'requested' },
  { name: 'approveReturn', run: approveReturn, from: 'requested', to: 'approved' },
  { name: 'rejectReturn', run: rejectReturn, from: 'requested', to: 'rejected' },
  { name: 'receiveReturn', run: receiveReturn, from: 'approved', to: 'received' },
  { name: 'closeReturn', run: closeReturn, from: 'received', to: 'closed' },
] as const;
const ALL_RETURN_STATUSES = ['none', 'requested', 'approved', 'rejected', 'received', 'closed'];
const RTO_STATES = { status: 'shipped', fulfilmentStatus: 'rto' };

describe.each(STEPS)('$name', ({ run, from, to }) => {
  it.each([
    ['delivered', {}],
    ['returned to origin', RTO_STATES],
  ])('moves the %s order from %s to %s writing only the return status', async (_label, state) => {
    const { db, recorded } = fakeDatabase({ order: orderRow({ ...state, returnStatus: from }) });
    const result = await run(db, stepRequest());
    expect(result.replayed).toBe(false);
    expect(result.order).toMatchObject({
      returnStatus: to,
      paymentStatus: 'partially_paid',
      version: 7,
    });
    expect(recorded.orderUpdates).toHaveLength(1);
    expect(Object.keys(recorded.orderUpdates[0]!).sort()).toEqual([
      'returnStatus',
      'updatedAt',
      'version',
    ]);
    expect(recorded.orderUpdates[0]).toMatchObject({ returnStatus: to });
    expect(recorded.inserted).toEqual([]);
    expect(recorded.otherUpdates).toBe(0);
  });

  it('replays only the exact target status after re-verifying the deducted ledger, writing nothing', async () => {
    const { db, recorded } = fakeDatabase({ order: orderRow({ returnStatus: to }) });
    const result = await run(db, stepRequest());
    expect(result.replayed).toBe(true);
    expect(result.order.returnStatus).toBe(to);
    expect(recorded.orderUpdates).toEqual([]);
    expect(recorded.inserted).toEqual([]);
  });

  it('refuses every other return status with 422 on returnStatus and writes nothing', async () => {
    for (const returnStatus of ALL_RETURN_STATUSES.filter(
      (status) => status !== from && status !== to
    )) {
      const { db, recorded } = fakeDatabase({ order: orderRow({ returnStatus }) });
      await expect(run(db, stepRequest())).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { returnStatus: expect.any(String) },
      });
      expect(recorded.orderUpdates).toEqual([]);
    }
  });

  it('fails closed on a ledger that is not exactly reserved then deducted, replay or not', async () => {
    const faults = [
      [DEDUCTED[0]!],
      [...DEDUCTED, { kind: 'release', orderItemId: LINE_ID, variantId: VARIANT_ID, quantity: 2 }],
      [DEDUCTED[1]!],
      [DEDUCTED[0]!, { ...DEDUCTED[1]!, quantity: 1 }],
      [],
    ];
    for (const movements of faults) {
      for (const returnStatus of [from, to]) {
        const { db, recorded } = fakeDatabase({ order: orderRow({ returnStatus }), movements });
        await expect(run(db, stepRequest())).rejects.toThrow('order_ledger_inconsistent');
        expect(recorded.orderUpdates).toEqual([]);
      }
    }
  });

  it('refuses a caller without orders.create, a non-member and a missing order', async () => {
    const forbidden = fakeDatabase({ order: orderRow({ returnStatus: from }) });
    await expect(
      run(forbidden.db, stepRequest({ permissions: ['orders.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
    const stranger = fakeDatabase({ order: orderRow({ returnStatus: from }), members: [] });
    await expect(run(stranger.db, stepRequest())).rejects.toMatchObject({ kind: 'forbidden' });
    const missing = fakeDatabase({ order: null });
    await expect(run(missing.db, stepRequest())).rejects.toMatchObject({ kind: 'not_found' });
    for (const { recorded } of [forbidden, stranger, missing]) {
      expect(recorded.orderUpdates).toEqual([]);
    }
  });

  it('throws when the state changed under the guarded update instead of overwriting it', async () => {
    const { db } = fakeDatabase({ order: orderRow({ returnStatus: from }), updatedOrder: [] });
    await expect(run(db, stepRequest())).rejects.toThrow('order_state_changed');
  });
});

describe('requestReturn state rules', () => {
  it('refuses a parcel that was not delivered or returned to origin', async () => {
    const states = [
      { status: 'shipped', fulfilmentStatus: 'shipped' },
      { status: 'processing', fulfilmentStatus: 'packed' },
      { status: 'confirmed', fulfilmentStatus: 'unfulfilled' },
      { status: 'cancelled', fulfilmentStatus: 'unfulfilled' },
    ];
    for (const state of states) {
      const { db, recorded } = fakeDatabase({ order: orderRow(state) });
      await expect(requestReturn(db, stepRequest())).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { returnStatus: expect.any(String) },
      });
      expect(recorded.orderUpdates).toEqual([]);
    }
  });

  it('never re-opens a rejected return: a new request after a rejection is refused', async () => {
    const { db } = fakeDatabase({ order: orderRow({ returnStatus: 'rejected' }) });
    await expect(requestReturn(db, stepRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
    });
  });
});

describe('approveReturn and rejectReturn exclusivity', () => {
  it('refuses to approve a rejected return and to reject an approved one', async () => {
    const rejected = fakeDatabase({ order: orderRow({ returnStatus: 'rejected' }) });
    await expect(approveReturn(rejected.db, stepRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    const approved = fakeDatabase({ order: orderRow({ returnStatus: 'approved' }) });
    await expect(rejectReturn(approved.db, stepRequest())).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    expect(rejected.recorded.orderUpdates).toEqual([]);
    expect(approved.recorded.orderUpdates).toEqual([]);
  });
});
