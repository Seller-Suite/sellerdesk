import {
  assertFulfilmentStatusTransition,
  assertOrderStatusTransition,
  assertReturnStatusTransition,
  canTransitionFulfilmentStatus,
  canTransitionOrderStatus,
  canTransitionReturnStatus,
  FULFILMENT_STATUS_TRANSITIONS,
  ORDER_FULFILMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUS_TRANSITIONS,
  ORDER_STATUSES,
  OrderDomainError,
  RETURN_STATUS_TRANSITIONS,
  type OrderStates,
} from '../../src';

/** A set of order states, defaulting to a brand-new order. */
const states = (overrides: Partial<OrderStates> = {}): OrderStates => ({
  status: 'new',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  ...overrides,
});

/** Captures the domain error code thrown by a call. */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof OrderDomainError ? error.code : 'NOT_DOMAIN_ERROR';
  }
  return undefined;
}

describe('transition tables', () => {
  it('lists exactly the expected order edges and every other pair is rejected', () => {
    const allowed = [
      'new>confirmed',
      'new>cancelled',
      'confirmed>processing',
      'confirmed>cancelled',
      'processing>shipped',
      'processing>cancelled',
      'shipped>delivered',
      'shipped>returned',
      'delivered>returned',
    ];
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        expect(canTransitionOrderStatus(from, to)).toBe(allowed.includes(`${from}>${to}`));
      }
    }
    expect(ORDER_STATUS_TRANSITIONS.cancelled).toEqual([]);
    expect(ORDER_STATUS_TRANSITIONS.returned).toEqual([]);
  });

  it('lists exactly the expected fulfilment edges', () => {
    const allowed = [
      'unfulfilled>packed',
      'packed>unfulfilled',
      'packed>shipped',
      'shipped>delivered',
      'shipped>rto',
    ];
    for (const from of ORDER_FULFILMENT_STATUSES) {
      for (const to of ORDER_FULFILMENT_STATUSES) {
        expect(canTransitionFulfilmentStatus(from, to)).toBe(allowed.includes(`${from}>${to}`));
      }
    }
    expect(FULFILMENT_STATUS_TRANSITIONS.delivered).toEqual([]);
  });

  it('lists exactly the expected return edges', () => {
    const allowed = [
      'none>requested',
      'requested>approved',
      'requested>rejected',
      'approved>received',
      'received>closed',
    ];
    for (const from of ORDER_RETURN_STATUSES) {
      for (const to of ORDER_RETURN_STATUSES) {
        expect(canTransitionReturnStatus(from, to)).toBe(allowed.includes(`${from}>${to}`));
      }
    }
    expect(RETURN_STATUS_TRANSITIONS.closed).toEqual([]);
  });
});

describe('assertOrderStatusTransition', () => {
  it('allows moves whose fulfilment requirement is met', () => {
    expect(() => assertOrderStatusTransition(states(), 'confirmed')).not.toThrow();
    expect(() =>
      assertOrderStatusTransition(
        states({ status: 'confirmed', fulfilmentStatus: 'unfulfilled' }),
        'cancelled'
      )
    ).not.toThrow();
    expect(() =>
      assertOrderStatusTransition(
        states({ status: 'processing', fulfilmentStatus: 'shipped' }),
        'shipped'
      )
    ).not.toThrow();
    expect(() =>
      assertOrderStatusTransition(
        states({ status: 'shipped', fulfilmentStatus: 'delivered' }),
        'delivered'
      )
    ).not.toThrow();
    expect(() =>
      assertOrderStatusTransition(
        states({ status: 'shipped', fulfilmentStatus: 'rto', returnStatus: 'received' }),
        'returned'
      )
    ).not.toThrow();
    expect(() =>
      assertOrderStatusTransition(
        states({ status: 'delivered', fulfilmentStatus: 'delivered', returnStatus: 'closed' }),
        'returned'
      )
    ).not.toThrow();
  });

  it('never leaves a cancelled order packed: a packed order must be unpacked first', () => {
    const packed = states({ status: 'confirmed', fulfilmentStatus: 'packed' });
    expect(codeOf(() => assertOrderStatusTransition(packed, 'cancelled'))).toBe(
      'TRANSITION_BLOCKED'
    );
    expect(() => assertFulfilmentStatusTransition(packed, 'unfulfilled')).not.toThrow();
    expect(() =>
      assertOrderStatusTransition({ ...packed, fulfilmentStatus: 'unfulfilled' }, 'cancelled')
    ).not.toThrow();
    expect(
      codeOf(() =>
        assertFulfilmentStatusTransition(
          states({ status: 'cancelled', fulfilmentStatus: 'unfulfilled' }),
          'packed'
        )
      )
    ).toBe('TRANSITION_BLOCKED');
  });

  it('allows returned only after the return is received or closed, never automatically', () => {
    for (const returnStatus of ['none', 'requested', 'approved', 'rejected'] as const) {
      for (const [status, fulfilmentStatus] of [
        ['delivered', 'delivered'],
        ['shipped', 'rto'],
      ] as const) {
        expect(
          codeOf(() =>
            assertOrderStatusTransition(
              states({ status, fulfilmentStatus, returnStatus }),
              'returned'
            )
          )
        ).toBe('TRANSITION_BLOCKED');
      }
    }
  });

  it('rejects a move the table forbids', () => {
    expect(codeOf(() => assertOrderStatusTransition(states(), 'shipped'))).toBe(
      'INVALID_TRANSITION'
    );
    expect(
      codeOf(() => assertOrderStatusTransition(states({ status: 'cancelled' }), 'confirmed'))
    ).toBe('INVALID_TRANSITION');
  });

  it('blocks a move whose fulfilment requirement is not met', () => {
    expect(
      codeOf(() =>
        assertOrderStatusTransition(
          states({ status: 'processing', fulfilmentStatus: 'shipped' }),
          'cancelled'
        )
      )
    ).toBe('TRANSITION_BLOCKED');
    expect(
      codeOf(() => assertOrderStatusTransition(states({ status: 'processing' }), 'shipped'))
    ).toBe('TRANSITION_BLOCKED');
    expect(
      codeOf(() =>
        assertOrderStatusTransition(
          states({ status: 'shipped', fulfilmentStatus: 'shipped' }),
          'delivered'
        )
      )
    ).toBe('TRANSITION_BLOCKED');
  });

  it('does not let payment or return state gate an order move', () => {
    expect(() =>
      assertOrderStatusTransition(states({ returnStatus: 'closed' }), 'confirmed')
    ).not.toThrow();
  });
});

describe('assertFulfilmentStatusTransition', () => {
  it('allows entries from the permitted order statuses', () => {
    expect(() =>
      assertFulfilmentStatusTransition(states({ status: 'confirmed' }), 'packed')
    ).not.toThrow();
    expect(() =>
      assertFulfilmentStatusTransition(
        states({ status: 'processing', fulfilmentStatus: 'packed' }),
        'shipped'
      )
    ).not.toThrow();
    expect(() =>
      assertFulfilmentStatusTransition(
        states({ status: 'shipped', fulfilmentStatus: 'shipped' }),
        'rto'
      )
    ).not.toThrow();
    expect(() =>
      assertFulfilmentStatusTransition(
        states({ status: 'confirmed', fulfilmentStatus: 'packed' }),
        'unfulfilled'
      )
    ).not.toThrow();
  });

  it('rejects forbidden moves and blocks entries from the wrong order status', () => {
    expect(
      codeOf(() => assertFulfilmentStatusTransition(states({ status: 'confirmed' }), 'shipped'))
    ).toBe('INVALID_TRANSITION');
    expect(codeOf(() => assertFulfilmentStatusTransition(states(), 'packed'))).toBe(
      'TRANSITION_BLOCKED'
    );
    expect(
      codeOf(() =>
        assertFulfilmentStatusTransition(
          states({ status: 'cancelled', fulfilmentStatus: 'packed' }),
          'shipped'
        )
      )
    ).toBe('TRANSITION_BLOCKED');
  });
});

describe('assertReturnStatusTransition', () => {
  it('allows a request after delivery or return to origin', () => {
    expect(() =>
      assertReturnStatusTransition(states({ fulfilmentStatus: 'delivered' }), 'requested')
    ).not.toThrow();
    expect(() =>
      assertReturnStatusTransition(states({ fulfilmentStatus: 'rto' }), 'requested')
    ).not.toThrow();
  });

  it('allows later return steps whatever the fulfilment status', () => {
    expect(() =>
      assertReturnStatusTransition(states({ returnStatus: 'requested' }), 'approved')
    ).not.toThrow();
  });

  it('rejects forbidden moves and a request before the parcel is back', () => {
    expect(codeOf(() => assertReturnStatusTransition(states(), 'approved'))).toBe(
      'INVALID_TRANSITION'
    );
    expect(codeOf(() => assertReturnStatusTransition(states(), 'requested'))).toBe(
      'TRANSITION_BLOCKED'
    );
  });
});
