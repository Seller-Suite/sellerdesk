import type { Permission } from '@repo/contracts';

import type { QuickEditOrderRow, QuickEditScope } from '@/orders/quickEdit/types';

/** A signed-in member who may change orders, with ids that are obvious test data. */
export function buildScope(overrides: Partial<QuickEditScope> = {}): QuickEditScope {
  const permissions: Permission[] = ['orders.read', 'orders.create'];
  return { userId: 'user-1', workspaceId: 'workspace-1', permissions, ...overrides };
}

/** A new, unpaid-looking order row; override any state to build another case. */
export function buildRow(overrides: Partial<QuickEditOrderRow> = {}): QuickEditOrderRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    orderNumber: 'ORD-000001',
    status: 'new',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    updatedAt: '2026-12-30T10:00:00.000Z',
    ...overrides,
  };
}

/** Sets the window width the layout hooks read, so a test can pick the phone, tablet or laptop layout. */
export function buildWindow(width: number) {
  return {
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  };
}
