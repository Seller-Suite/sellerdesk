import type { CreateManualOrderInput, Permission, PublicOrder } from '@repo/contracts';

export type CreateOrderRequest = {
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  idempotencyKey: string;
  input: CreateManualOrderInput;
};

export type CreateOrderResult = {
  order: PublicOrder;
  /** True when the idempotency key had already created this order, so nothing new was written. */
  replayed: boolean;
};

export type OrderCreator = (request: CreateOrderRequest) => Promise<CreateOrderResult>;
