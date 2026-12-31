import { ChannelType } from '@repo/contracts';

import type { CustomerDetail, CustomerDirectoryScope, CustomerListPage } from '@/customers/types';

export const TEST_SCOPE: CustomerDirectoryScope = {
  userId: 'test-user',
  sessionId: 'test-session',
  sessionUserId: 'test-user',
  clientRevision: 0,
  workspaceId: 'workspace-test-1',
  permissions: ['inbox.read'],
};

export const TEST_CUSTOMER_ID = '00000000-0000-4000-8000-000000000001';
export const TEST_OTHER_CUSTOMER_ID = '00000000-0000-4000-8000-000000000002';
export const TEST_ORDER_ID = '00000000-0000-4000-8000-0000000000a1';

export const TEST_LIST_PAGE: CustomerListPage = {
  items: [
    { customerId: TEST_CUSTOMER_ID, displayName: 'TEST-ONLY Asha Buyer', phoneLast4: '0001' },
    { customerId: TEST_OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Ravi Buyer', phoneLast4: null },
  ],
  nextCursor: null,
};

export const TEST_DETAIL: CustomerDetail = {
  customerId: TEST_CUSTOMER_ID,
  displayName: 'TEST-ONLY Asha Buyer',
  phoneLast4: '0001',
  channels: [ChannelType.WHATSAPP],
  customerSince: '2026-01-15T10:00:00.000Z',
  tags: ['TEST-VIP'],
  orders: {
    totalOrders: 2,
    totalSpentMinor: 250050,
    currency: 'INR',
    recent: [
      {
        orderId: TEST_ORDER_ID,
        orderNumber: 'ORD-001001',
        status: 'new',
        placedAt: '2026-02-01T08:00:00.000Z',
        totalMinor: 120000,
        currency: 'INR',
      },
    ],
  },
};
