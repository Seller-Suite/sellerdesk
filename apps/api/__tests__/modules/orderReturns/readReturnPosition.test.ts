import * as contracts from '@repo/contracts';
import { WorkspaceRole, type Permission } from '@repo/contracts';
import type { Database } from '@repo/database';

import { ORDER_READ_TRANSACTION } from '../../../src/modules/orders/constants';
import { OrderRequestError } from '../../../src/modules/orders/errors';
import * as orderReturnsModule from '../../../src/modules/orderReturns';
import { readReturnPosition } from '../../../src/modules/orderReturns/readReturnPosition';
import type { ReturnPositionRequest } from '../../../src/modules/orderReturns/types';

// Synthetic, reserved identifiers only; nothing here is real customer, catalog or stock data.
const USER_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const VARIANT_A = '55555555-5555-4555-8555-555555555555';
const VARIANT_B = '66666666-6666-4666-8666-666666666666';
const ITEM_A = '77777777-7777-4777-8777-777777777777';
const ITEM_B = '88888888-8888-4888-8888-888888888888';

const REQUEST: ReturnPositionRequest = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  permissions: ['orders.read'] as Permission[],
  orderId: ORDER_ID,
};

type Row = Record<string, unknown>;

/** One order of two lines, shipped and received back, unless a test overrides a field. */
function orderRow(overrides: Row = {}): Row {
  return {
    id: ORDER_ID,
    version: 4,
    status: 'delivered',
    fulfilmentStatus: 'delivered',
    returnStatus: 'received',
    lineCount: 2,
    ...overrides,
  };
}

/** The two lines of the order, in position order. */
function itemRows(): Row[] {
  return [
    { id: ITEM_A, variantId: VARIANT_A, quantity: 3, position: 1 },
    { id: ITEM_B, variantId: VARIANT_B, quantity: 2, position: 2 },
  ];
}

/** One stock movement of a line; restock rows carry the inspected flag the ledger check requires. */
function movement(orderItemId: string, kind: string, quantity: number, extra: Row = {}): Row {
  const variantId = orderItemId === ITEM_A ? VARIANT_A : VARIANT_B;
  return { orderItemId, variantId, kind, quantity, inspected: false, ...extra };
}

/** The reserve and deduct rows of a fully shipped order. */
function shippedMovements(): Row[] {
  return [
    movement(ITEM_A, 'reserve', 3),
    movement(ITEM_A, 'deduct', 3),
    movement(ITEM_B, 'reserve', 2),
    movement(ITEM_B, 'deduct', 2),
  ];
}

type Answers = { member?: Row[]; order?: Row[]; items?: Row[]; movements?: Row[] };

/**
 * A read-only database seam. Every `select` consumes the next answer in the order the reader asks (member,
 * order, lines, movements) and records the table it read; the transaction exposes nothing but `select`, so any
 * insert, update or delete would throw. The reader's own SQL builders still run against the real table objects.
 */
function fakeDatabase(answers: Answers) {
  const queue = [
    answers.member ?? [{ role: WorkspaceRole.OWNER }],
    answers.order ?? [orderRow()],
    answers.items ?? itemRows(),
    answers.movements ?? shippedMovements(),
  ];
  const reads: unknown[] = [];
  const transaction = jest.fn(async (run: (tx: unknown) => unknown, config?: unknown) => {
    void config;
    const tx = {
      select: () => {
        const rows = queue.shift() ?? [];
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            reads.push(table);
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          then: (resolve: (value: Row[]) => unknown) => resolve(rows),
        };
        return chain;
      },
    };
    return run(tx);
  });
  return { db: { transaction } as unknown as Database, transaction, reads, queue };
}

// Every current role can read orders, so the reader's own role re-check is exercised by withdrawing that one answer.
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual<typeof import('@repo/contracts')>('@repo/contracts');
  return { ...actual, roleHasPermission: jest.fn(actual.roleHasPermission) };
});

describe('readReturnPosition', () => {
  describe('refuses before opening a snapshot', () => {
    it.each([
      ['a caller without orders.read', { permissions: [] as Permission[] }],
      ['a malformed workspace id', { workspaceId: 'not-a-uuid' }],
      ['a malformed member id', { memberId: 'not-a-uuid' }],
      ['a malformed user id', { userId: 'not-a-uuid' }],
    ])('answers forbidden and reads nothing for %s', async (_name, override) => {
      const { db, transaction } = fakeDatabase({});
      await expect(readReturnPosition(db, { ...REQUEST, ...override })).rejects.toMatchObject({
        name: 'OrderRequestError',
        kind: 'forbidden',
      });
      expect(transaction).not.toHaveBeenCalled();
    });

    it('answers not found for a malformed order id, with no read', async () => {
      const { db, transaction } = fakeDatabase({});
      await expect(
        readReturnPosition(db, { ...REQUEST, orderId: 'not-a-uuid' })
      ).rejects.toMatchObject({ kind: 'not_found' });
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe('re-checks the member inside the snapshot', () => {
    it('opens one repeatable-read, read-only transaction', async () => {
      const { db, transaction } = fakeDatabase({});
      await readReturnPosition(db, REQUEST);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(transaction.mock.calls[0]?.[1]).toEqual(ORDER_READ_TRANSACTION);
    });

    it('refuses a member that no longer belongs to this user, workspace or an active workspace', async () => {
      const { db, reads, queue } = fakeDatabase({ member: [] });
      await expect(readReturnPosition(db, REQUEST)).rejects.toMatchObject({ kind: 'forbidden' });
      // Only the member lookup ran; no order, line or stock row was read.
      expect(reads).toHaveLength(1);
      expect(queue).toHaveLength(3);
    });

    it('refuses a member whose stored role is not a workspace role', async () => {
      const { db, reads } = fakeDatabase({ member: [{ role: 'not-a-role' }] });
      await expect(readReturnPosition(db, REQUEST)).rejects.toBeInstanceOf(OrderRequestError);
      expect(reads).toHaveLength(1);
    });

    it('refuses a member whose current role no longer grants orders.read, whatever the request claimed', async () => {
      jest.mocked(contracts.roleHasPermission).mockReturnValueOnce(false);
      const { db, reads } = fakeDatabase({});
      await expect(readReturnPosition(db, REQUEST)).rejects.toMatchObject({ kind: 'forbidden' });
      expect(reads).toHaveLength(1);
    });

    it('answers not found, after the member check only, for an order outside the workspace', async () => {
      const { db, reads } = fakeDatabase({ order: [] });
      await expect(readReturnPosition(db, REQUEST)).rejects.toMatchObject({ kind: 'not_found' });
      expect(reads).toHaveLength(2);
    });
  });

  describe('refuses a partial order instead of reporting it', () => {
    it.each([
      ['no lines', { items: [] as Row[] }],
      ['fewer lines than the sealed count', { items: [itemRows()[0]!] }],
      ['more lines than the sealed count', { order: [orderRow({ lineCount: 1 })] }],
    ])('fails closed with an internal error for %s', async (_name, answers) => {
      const { db, reads } = fakeDatabase(answers);
      const error = await readReturnPosition(db, REQUEST).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(OrderRequestError);
      expect((error as Error).message).toBe('order_lines_inconsistent');
      // The stock movements are never read for a partial order.
      expect(reads).toHaveLength(3);
    });
  });

  describe('reports the position from the order own records', () => {
    it('shows an authorized order with no return and nothing shipped as not deducted and not open', async () => {
      const { db } = fakeDatabase({
        order: [
          orderRow({ status: 'confirmed', fulfilmentStatus: 'unfulfilled', returnStatus: 'none' }),
        ],
        movements: [movement(ITEM_A, 'reserve', 3), movement(ITEM_B, 'reserve', 2)],
      });
      await expect(readReturnPosition(db, REQUEST)).resolves.toEqual({
        orderId: ORDER_ID,
        orderVersion: 4,
        status: 'confirmed',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
        ledger: 'not_deducted',
        restockOpen: false,
        lines: [
          { orderItemId: ITEM_A, orderedQuantity: 3, deductedQuantity: 0, restockedQuantity: null },
          { orderItemId: ITEM_B, orderedQuantity: 2, deductedQuantity: 0, restockedQuantity: null },
        ],
      });
    });

    it('opens the restock for a received return whose lines were deducted and not yet restocked', async () => {
      const { db } = fakeDatabase({});
      const position = await readReturnPosition(db, REQUEST);
      expect(position).toMatchObject({
        ledger: 'deducted',
        returnStatus: 'received',
        restockOpen: true,
      });
      expect(position.lines).toEqual([
        { orderItemId: ITEM_A, orderedQuantity: 3, deductedQuantity: 3, restockedQuantity: null },
        { orderItemId: ITEM_B, orderedQuantity: 2, deductedQuantity: 2, restockedQuantity: null },
      ]);
    });

    it('keeps the restock open while one line is still not restocked, and reports the restocked quantity', async () => {
      const { db } = fakeDatabase({
        movements: [...shippedMovements(), movement(ITEM_A, 'restock', 2, { inspected: true })],
      });
      const position = await readReturnPosition(db, REQUEST);
      expect(position.ledger).toBe('deducted');
      expect(position.restockOpen).toBe(true);
      expect(position.lines.map((line) => line.restockedQuantity)).toEqual([2, null]);
    });

    it('closes the restock once every deducted line has its inspected restock', async () => {
      const { db } = fakeDatabase({
        movements: [
          ...shippedMovements(),
          movement(ITEM_A, 'restock', 3, { inspected: true }),
          movement(ITEM_B, 'restock', 1, { inspected: true }),
        ],
      });
      const position = await readReturnPosition(db, REQUEST);
      expect(position.restockOpen).toBe(false);
      expect(position.lines.map((line) => line.restockedQuantity)).toEqual([3, 1]);
    });

    it('does not open a restock before the return is received', async () => {
      const { db } = fakeDatabase({ order: [orderRow({ returnStatus: 'approved' })] });
      const position = await readReturnPosition(db, REQUEST);
      expect(position).toMatchObject({ ledger: 'deducted', returnStatus: 'approved' });
      expect(position.restockOpen).toBe(false);
    });
  });

  describe('fails closed on a stock record that does not match the lines', () => {
    it.each([
      ['a restock that was not inspected', [...shippedMovements(), movement(ITEM_A, 'restock', 1)]],
      [
        'a restock larger than the deduction',
        [...shippedMovements(), movement(ITEM_A, 'restock', 9, { inspected: true })],
      ],
      [
        'a second restock of one line',
        [
          ...shippedMovements(),
          movement(ITEM_A, 'restock', 1, { inspected: true }),
          movement(ITEM_A, 'restock', 1, { inspected: true }),
        ],
      ],
      [
        'a deduction with no reservation',
        [movement(ITEM_A, 'deduct', 3), movement(ITEM_B, 'deduct', 2)],
      ],
      [
        'a line deducted while another was not',
        [...shippedMovements().slice(0, 2), movement(ITEM_B, 'reserve', 2)],
      ],
    ])(
      'reports inconsistent, with nothing deducted or restocked and no restock, for %s',
      async (_name, movements) => {
        const { db } = fakeDatabase({ movements });
        const position = await readReturnPosition(db, REQUEST);
        expect(position.ledger).toBe('inconsistent');
        expect(position.restockOpen).toBe(false);
        for (const line of position.lines) {
          expect(line.deductedQuantity).toBe(0);
          expect(line.restockedQuantity).toBeNull();
        }
      }
    );

    it('treats a release-only record of a cancelled order as never deducted, not as a fault', async () => {
      const { db } = fakeDatabase({
        order: [
          orderRow({ status: 'cancelled', fulfilmentStatus: 'unfulfilled', returnStatus: 'none' }),
        ],
        movements: [
          movement(ITEM_A, 'reserve', 3),
          movement(ITEM_A, 'release', 3),
          movement(ITEM_B, 'reserve', 2),
          movement(ITEM_B, 'release', 2),
        ],
      });
      const position = await readReturnPosition(db, REQUEST);
      expect(position.ledger).toBe('not_deducted');
      expect(position.restockOpen).toBe(false);
    });

    it('rethrows an unexpected error from the classifier instead of calling it a stock fault', async () => {
      const { db } = fakeDatabase({ movements: [null as unknown as Row] });
      const error = await readReturnPosition(db, REQUEST).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TypeError);
    });
  });

  describe('keeps to the response contract', () => {
    it('rejects a stored order whose state is outside the contract rather than returning it', async () => {
      const { db } = fakeDatabase({ order: [orderRow({ status: 'not-a-status' })] });
      await expect(readReturnPosition(db, REQUEST)).rejects.toMatchObject({ name: 'ZodError' });
    });

    it('rejects a stored order version that is not a positive integer', async () => {
      const { db } = fakeDatabase({ order: [orderRow({ version: 0 })] });
      await expect(readReturnPosition(db, REQUEST)).rejects.toMatchObject({ name: 'ZodError' });
    });

    it('is read-only: the transaction offers no write and every read is a select of an order table', async () => {
      const { db, reads } = fakeDatabase({});
      await readReturnPosition(db, REQUEST);
      expect(reads).toHaveLength(4);
      expect(new Set(reads).size).toBe(4);
    });
  });
});

describe('the order returns module entry', () => {
  it('exposes the same reader and route factory the API entry point wires', () => {
    expect(orderReturnsModule.readReturnPosition).toBe(readReturnPosition);
    expect(typeof orderReturnsModule.createOrderReturnRoutes).toBe('function');
  });
});
