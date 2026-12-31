import type { Permission } from '@repo/contracts';

export type OrderDetailScope = {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
};

export type GuardedOrderDetailProps = {
  scope: OrderDetailScope;
  orderId: string;
  /** True only while the instance that owns this detail is mounted and its visit is current. */
  isLive: () => boolean;
  onBack: () => void;
  onAccessLost: () => void;
};

export type OrderDetailHostProps = {
  orderId: string;
  onBack: () => void;
};
