import { canOpenRecentOrders, resolveRecentOrderHref } from '@/customers/recentOrderOpen';
import type { RecentOrderOpenRequest } from '@/customers/types';

import { TEST_CUSTOMER_ID, TEST_ORDER_ID, TEST_OTHER_CUSTOMER_ID } from '../utils/customerFixtures';
import {
  orderHref,
  TEST_DETAIL_TWO_ORDERS,
  TEST_ORDERS_SCOPE,
  TEST_OTHER_CUSTOMER_ORDER_ID,
  TEST_OTHER_DETAIL,
} from '../utils/customerRecentOrderFixtures';

/** A request that is valid on every axis; each test breaks exactly one. */
function request(overrides: Partial<RecentOrderOpenRequest> = {}): RecentOrderOpenRequest {
  return {
    orderId: TEST_ORDER_ID,
    scope: TEST_ORDERS_SCOPE,
    selectedId: TEST_CUSTOMER_ID,
    detail: { isSuccess: true, isFetching: false, data: TEST_DETAIL_TWO_ORDERS },
    isCurrent: () => true,
    screenFocused: true,
    ...overrides,
  };
}

describe('canOpenRecentOrders', () => {
  it('needs the existing orders.read permission and nothing broader', () => {
    expect(canOpenRecentOrders(['inbox.read', 'orders.read'])).toBe(true);
    expect(canOpenRecentOrders(['inbox.read'])).toBe(false);
    expect(canOpenRecentOrders(['orders.create', 'orders.write'])).toBe(false);
    expect(canOpenRecentOrders([])).toBe(false);
  });
});

describe('resolveRecentOrderHref', () => {
  it('returns the existing order route with the order id as the only parameter', () => {
    const href = resolveRecentOrderHref(request());
    expect(href).toEqual(orderHref(TEST_ORDER_ID));
    expect(JSON.stringify(href)).not.toContain(TEST_CUSTOMER_ID);
    expect(JSON.stringify(href)).not.toContain(TEST_ORDERS_SCOPE.workspaceId);
    expect(JSON.stringify(href)).not.toContain(TEST_ORDERS_SCOPE.userId);
  });

  it.each([
    ['a retired, refused or superseded render', { isCurrent: () => false }],
    ['another screen on top', { screenFocused: false }],
    ['no order permission', { scope: { ...TEST_ORDERS_SCOPE, permissions: ['inbox.read'] } }],
    ['no selected customer', { selectedId: null }],
    ['a different selected customer', { selectedId: TEST_OTHER_CUSTOMER_ID }],
    [
      'a profile that has not succeeded',
      { detail: { isSuccess: false, isFetching: false, data: undefined } },
    ],
    [
      'a profile being re-read',
      { detail: { isSuccess: true, isFetching: true, data: TEST_DETAIL_TWO_ORDERS } },
    ],
    [
      'a profile answering for another customer',
      { detail: { isSuccess: true, isFetching: false, data: TEST_OTHER_DETAIL } },
    ],
    [
      'a profile without order data for the role',
      {
        detail: {
          isSuccess: true,
          isFetching: false,
          data: { ...TEST_DETAIL_TWO_ORDERS, orders: null },
        },
      },
    ],
    ['an order the profile did not list', { orderId: TEST_OTHER_CUSTOMER_ORDER_ID }],
    ['an order id nobody listed', { orderId: '../../admin' }],
  ] satisfies [string, Partial<RecentOrderOpenRequest>][])('refuses %s', (_name, overrides) => {
    expect(resolveRecentOrderHref(request(overrides))).toBeNull();
  });
});
