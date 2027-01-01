import { ChannelType } from '@repo/contracts';

import type { CustomerDetail, CustomerDirectoryScope } from '@/customers/types';

import { TEST_DETAIL, TEST_ORDER_ID, TEST_OTHER_CUSTOMER_ID, TEST_SCOPE } from './customerFixtures';

/** A scope whose workspace grants the existing order permission on top of the customer directory one. */
export const TEST_ORDERS_SCOPE: CustomerDirectoryScope = {
  ...TEST_SCOPE,
  permissions: ['inbox.read', 'orders.read'],
};

export const TEST_SECOND_ORDER_ID = '00000000-0000-4000-8000-0000000000a2';
export const TEST_OTHER_CUSTOMER_ORDER_ID = '00000000-0000-4000-8000-0000000000b1';
const PLACED_AT = '2026-02-01T08:00:00.000Z';

/** The first synthetic customer with two recent orders. */
export const TEST_DETAIL_TWO_ORDERS: CustomerDetail = {
  ...TEST_DETAIL,
  orders: {
    totalOrders: 2,
    totalSpentMinor: 250050,
    currency: 'INR',
    recent: [
      {
        orderId: TEST_ORDER_ID,
        orderNumber: 'ORD-001001',
        status: 'new',
        placedAt: PLACED_AT,
        totalMinor: 120000,
        currency: 'INR',
      },
      {
        orderId: TEST_SECOND_ORDER_ID,
        orderNumber: 'ORD-001002',
        status: 'confirmed',
        placedAt: PLACED_AT,
        totalMinor: 130050,
        currency: 'INR',
      },
    ],
  },
};

/** The second synthetic customer, whose one order must never open from the first customer's profile. */
export const TEST_OTHER_DETAIL: CustomerDetail = {
  customerId: TEST_OTHER_CUSTOMER_ID,
  displayName: 'TEST-ONLY Ravi Buyer',
  phoneLast4: null,
  channels: [ChannelType.WHATSAPP],
  customerSince: '2026-01-20T10:00:00.000Z',
  tags: [],
  orders: {
    totalOrders: 1,
    totalSpentMinor: 5000,
    currency: 'INR',
    recent: [
      {
        orderId: TEST_OTHER_CUSTOMER_ORDER_ID,
        orderNumber: 'ORD-002001',
        status: 'new',
        placedAt: PLACED_AT,
        totalMinor: 5000,
        currency: 'INR',
      },
    ],
  },
};

/** The exact href the existing order route receives for an order id. */
export function orderHref(orderId: string) {
  return { pathname: '/orders/[orderId]', params: { orderId } };
}
