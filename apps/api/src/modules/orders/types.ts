import type {
  CreateManualOrderInput,
  ListOrdersQuery,
  ListOrdersResponse,
  OrderDetail,
  Permission,
  PublicOrder,
} from '@repo/contracts';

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

export type ListOrdersRequest = {
  workspaceId: string;
  permissions: readonly Permission[];
  query: ListOrdersQuery;
};

/** Pages one workspace's orders, newest first. */
export type OrderLister = (request: ListOrdersRequest) => Promise<ListOrdersResponse>;

export type GetOrderRequest = {
  workspaceId: string;
  permissions: readonly Permission[];
  orderId: string;
};

/** Reads one order of the workspace, or null when it does not exist there. */
export type OrderReader = (request: GetOrderRequest) => Promise<OrderDetail | null>;

export type ConfirmOrderRequest = {
  workspaceId: string;
  /** The acting member's id, recorded on each stock reservation. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type ConfirmOrderResult = {
  order: PublicOrder;
  /** True when the order was already confirmed, so nothing was written. */
  replayed: boolean;
};

/** Confirms one new order of the workspace and reserves its stock, or replays an earlier confirmation. */
export type OrderConfirmer = (request: ConfirmOrderRequest) => Promise<ConfirmOrderResult>;
