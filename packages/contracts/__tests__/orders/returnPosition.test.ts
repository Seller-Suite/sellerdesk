import {
  ORDER_RETURN_STATUSES,
  actorBoundReturnPositionRequestSchema,
  actorBoundReturnPositionResponseSchema,
  RETURN_POSITION_LEDGER_STATES,
  returnPositionLineSchema,
  returnPositionResponseSchema,
} from '../../src';

const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
const LINE_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

const line = {
  orderItemId: LINE_ID,
  orderedQuantity: 3,
  deductedQuantity: 3,
  restockedQuantity: null,
};
const position = {
  orderId: ORDER_ID,
  orderVersion: 5,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [line],
};

describe('returnPositionResponseSchema', () => {
  it('accepts a position and every ledger state and return status', () => {
    expect(returnPositionResponseSchema.parse(position)).toEqual(position);
    for (const ledger of RETURN_POSITION_LEDGER_STATES) {
      expect(returnPositionResponseSchema.safeParse({ ...position, ledger }).success).toBe(true);
    }
    for (const returnStatus of ORDER_RETURN_STATUSES) {
      expect(returnPositionResponseSchema.safeParse({ ...position, returnStatus }).success).toBe(
        true
      );
    }
  });

  it.each([
    ['a stock level', { ...position, onHand: 12 }],
    ['a payment or balance figure', { ...position, remainingMinor: 100 }],
    ['an unknown ledger state', { ...position, ledger: 'ok' }],
    ['an unknown return status', { ...position, returnStatus: 'refunded' }],
    ['a missing open flag', { ...position, restockOpen: undefined }],
    ['no lines', { ...position, lines: [] }],
    ['a non-uuid order id', { ...position, orderId: 'order-1' }],
    ['a zero version', { ...position, orderVersion: 0 }],
  ])('rejects %s', (_label, body) => {
    expect(returnPositionResponseSchema.safeParse(body).success).toBe(false);
  });
});

describe('returnPositionLineSchema', () => {
  it('accepts a line with and without a restock', () => {
    expect(returnPositionLineSchema.safeParse(line).success).toBe(true);
    expect(returnPositionLineSchema.safeParse({ ...line, restockedQuantity: 2 }).success).toBe(
      true
    );
    expect(returnPositionLineSchema.safeParse({ ...line, deductedQuantity: 0 }).success).toBe(true);
  });

  it.each([
    ['a zero restock', { ...line, restockedQuantity: 0 }],
    ['a fractional deduction', { ...line, deductedQuantity: 1.5 }],
    ['a negative deduction', { ...line, deductedQuantity: -1 }],
    ['a zero ordered quantity', { ...line, orderedQuantity: 0 }],
    ['a variant id', { ...line, variantId: LINE_ID }],
  ])('rejects %s', (_label, body) => {
    expect(returnPositionLineSchema.safeParse(body).success).toBe(false);
  });
});

describe('actor-bound return read contract', () => {
  const request = { expectedMemberId: ORDER_ID, expectedUserId: LINE_ID };
  const response = { workspaceId: LINE_ID, memberId: ORDER_ID, userId: LINE_ID, position };
  it('accepts exact canonical expected actor IDs and an actor envelope', () => {
    expect(actorBoundReturnPositionRequestSchema.parse(request)).toEqual(request);
    expect(actorBoundReturnPositionResponseSchema.parse(response)).toEqual(response);
  });
  it.each([
    { ...request, expectedMemberId: ORDER_ID.toUpperCase() },
    { ...request, expectedUserId: LINE_ID.toUpperCase() },
    { ...request, expectedUserId: undefined },
    { ...request, data: 'PRIVATE' },
  ])('rejects noncanonical or excessive actor request', (body) => {
    expect(actorBoundReturnPositionRequestSchema.safeParse(body).success).toBe(false);
  });
  it.each([
    { ...response, memberId: 'invalid' },
    { ...response, userId: undefined },
    { ...response, position: { ...position, onHand: 9 } },
    { ...response, payment: 100 },
  ])('rejects incomplete or excessive actor response', (body) => {
    expect(actorBoundReturnPositionResponseSchema.safeParse(body).success).toBe(false);
  });
});
