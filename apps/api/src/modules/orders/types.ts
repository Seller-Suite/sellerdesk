import type {
  CreateManualOrderInput,
  ListOrdersQuery,
  ListOrdersResponse,
  OrderDetail,
  Permission,
  PublicOrder,
} from '@repo/contracts';
import type { Database } from '@repo/database';

/** The transaction handle a service receives inside `db.transaction`. */
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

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

export type CancelOrderRequest = {
  workspaceId: string;
  /** The acting member's id, recorded on each stock release. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type CancelOrderResult = {
  order: PublicOrder;
  /** True when the order was already cancelled, so nothing was written. */
  replayed: boolean;
};

/** Cancels one pre-dispatch order of the workspace and releases its reserved stock, or replays an earlier cancellation. */
export type OrderCanceller = (request: CancelOrderRequest) => Promise<CancelOrderResult>;
