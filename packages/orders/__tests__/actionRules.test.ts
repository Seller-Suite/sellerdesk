import type { OrderStates } from '@repo/contracts';

import {
  canRestockReturn,
  getLedgerEntryAvailability,
  hasPermission,
  isTerminalOrderStatus,
  listAvailableOrderActions,
  type OrderActionSubject,
} from '../src/actionRules';
import type { OrderActionId } from '../src/types';

const MEMBER_WITH_ORDERS = ['orders.read', 'orders.create'] as const;
const MEMBER_WITH_PAYMENTS = [
  'orders.read',
  'orders.recordPayment',
  'orders.recordRefund',
] as const;

/** Builds the order states the rules read, defaulting to an unfulfilled processing order with no return. */
function buildStates(overrides: Partial<OrderStates> = {}): OrderStates {
  return {
    status: 'processing',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    ...overrides,
  };
}

/** Builds the states plus the payment position the ledger rules read. */
function buildSubject(
  overrides: Partial<OrderStates> = {},
  payment: { netPaidMinor: number; remainingMinor: number } = {
    netPaidMinor: 0,
    remainingMinor: 110790,
  }
): OrderActionSubject {
  return { ...buildStates(overrides), payment };
}

/** The step ids the rules offer for a state, in screen order, ignoring the permission flag. */
function offeredIds(states: OrderStates): OrderActionId[] {
  return listAvailableOrderActions(states, MEMBER_WITH_ORDERS).map((action) => action.id);
}

describe('listAvailableOrderActions', () => {
  it('offers confirm and cancel for a new order', () => {
    expect(offeredIds(buildStates({ status: 'new' }))).toEqual(['confirm', 'cancel']);
  });

  it('offers process and cancel for a confirmed order', () => {
    expect(offeredIds(buildStates({ status: 'confirmed' }))).toEqual(['process', 'cancel']);
  });

  it('offers cancel and pack for an unfulfilled processing order', () => {
    expect(offeredIds(buildStates())).toEqual(['cancel', 'pack']);
  });

  it('hides cancel once the parcel is packed, because a packed order cannot be cancelled', () => {
    expect(offeredIds(buildStates({ fulfilmentStatus: 'packed' }))).toEqual(['unpack', 'ship']);
  });

  it('offers deliver and return to origin for a shipped order', () => {
    expect(offeredIds(buildStates({ status: 'shipped', fulfilmentStatus: 'shipped' }))).toEqual([
      'deliver',
      'returnToOrigin',
    ]);
  });

  it('offers only a return request for a delivered order with no return', () => {
    expect(offeredIds(buildStates({ status: 'delivered', fulfilmentStatus: 'delivered' }))).toEqual(
      ['requestReturn']
    );
  });

  it('offers a return request for a returned-to-origin parcel', () => {
    expect(offeredIds(buildStates({ status: 'shipped', fulfilmentStatus: 'rto' }))).toEqual([
      'requestReturn',
    ]);
  });

  it('offers approve and reject for a requested return', () => {
    expect(
      offeredIds(
        buildStates({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          returnStatus: 'requested',
        })
      )
    ).toEqual(['approveReturn', 'rejectReturn']);
  });

  it('offers receive for an approved return and close for a received one', () => {
    expect(
      offeredIds(
        buildStates({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          returnStatus: 'approved',
        })
      )
    ).toEqual(['receiveReturn']);
    expect(
      offeredIds(
        buildStates({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          returnStatus: 'received',
        })
      )
    ).toEqual(['closeReturn']);
  });

  it('offers nothing for a cancelled order, which is terminal', () => {
    expect(offeredIds(buildStates({ status: 'cancelled' }))).toEqual([]);
  });

  it('marks each step as permitted only for a member with the order create permission', () => {
    const withPermission = listAvailableOrderActions(buildStates(), MEMBER_WITH_ORDERS);
    const withoutPermission = listAvailableOrderActions(buildStates(), ['orders.read']);

    expect(withPermission.every((action) => action.permitted)).toBe(true);
    expect(withoutPermission.every((action) => !action.permitted)).toBe(true);
    expect(withoutPermission.map((action) => action.id)).toEqual(['cancel', 'pack']);
  });
});

describe('canRestockReturn', () => {
  it('allows a restock only once the return is received', () => {
    expect(canRestockReturn(buildStates({ returnStatus: 'received' }))).toBe(true);
    for (const returnStatus of ['none', 'requested', 'approved', 'rejected', 'closed'] as const) {
      expect(canRestockReturn(buildStates({ returnStatus }))).toBe(false);
    }
  });
});

describe('isTerminalOrderStatus', () => {
  it('treats cancelled and returned as terminal and the rest as open', () => {
    expect(isTerminalOrderStatus('cancelled')).toBe(true);
    expect(isTerminalOrderStatus('returned')).toBe(true);
    expect(isTerminalOrderStatus('processing')).toBe(false);
    expect(isTerminalOrderStatus('delivered')).toBe(false);
  });
});

describe('getLedgerEntryAvailability', () => {
  it('allows a payment while money is still due on an open order', () => {
    expect(getLedgerEntryAvailability(buildSubject(), 'payment', MEMBER_WITH_PAYMENTS)).toEqual({
      available: true,
      permitted: true,
    });
  });

  it('refuses a payment when nothing is left to collect', () => {
    const settled = buildSubject({}, { netPaidMinor: 110790, remainingMinor: 0 });
    expect(getLedgerEntryAvailability(settled, 'payment', MEMBER_WITH_PAYMENTS).available).toBe(
      false
    );
  });

  it('refuses a payment on a closed order even when money is due', () => {
    const cancelled = buildSubject({ status: 'cancelled' });
    expect(getLedgerEntryAvailability(cancelled, 'payment', MEMBER_WITH_PAYMENTS).available).toBe(
      false
    );
  });

  it('allows a refund of money received, including on a closed order', () => {
    const closedAndPaid = buildSubject(
      { status: 'cancelled' },
      { netPaidMinor: 50000, remainingMinor: 60790 }
    );
    expect(getLedgerEntryAvailability(closedAndPaid, 'refund', MEMBER_WITH_PAYMENTS)).toEqual({
      available: true,
      permitted: true,
    });
  });

  it('refuses a refund when nothing net has been received', () => {
    expect(
      getLedgerEntryAvailability(buildSubject(), 'refund', MEMBER_WITH_PAYMENTS).available
    ).toBe(false);
  });

  it('reports the role as not permitted without the ledger permission for that kind', () => {
    expect(
      getLedgerEntryAvailability(buildSubject(), 'payment', MEMBER_WITH_ORDERS).permitted
    ).toBe(false);
    expect(
      getLedgerEntryAvailability(buildSubject(), 'refund', ['orders.recordPayment']).permitted
    ).toBe(false);
  });
});

describe('hasPermission', () => {
  it('is true only for a permission the member holds', () => {
    expect(hasPermission(MEMBER_WITH_ORDERS, 'orders.create')).toBe(true);
    expect(hasPermission(MEMBER_WITH_ORDERS, 'orders.recordPayment')).toBe(false);
  });
});
