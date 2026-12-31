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
  /** Exact signed-in session account; the current membership must still belong to it. */
  userId: string;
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

/** The verified session account and the member it acts as; when present, a read re-proves both in its own snapshot. */
export type OrderReadActorRef = { userId: string; memberId: string };

export type ListOrdersRequest = {
  workspaceId: string;
  permissions: readonly Permission[];
  query: ListOrdersQuery;
  search?: { text: string; memberId: string; userId: string };
  actor?: OrderReadActorRef;
};

/** Pages one workspace's orders, newest first. */
export type OrderLister = (request: ListOrdersRequest) => Promise<ListOrdersResponse>;

export type GetOrderRequest = {
  workspaceId: string;
  permissions: readonly Permission[];
  orderId: string;
  actor?: OrderReadActorRef;
};

/** Reads one order of the workspace, or null when it does not exist there. */
export type OrderReader = (request: GetOrderRequest) => Promise<OrderDetail | null>;

export type ConfirmOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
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
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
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

export type ShipOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id, recorded on each stock deduction. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type ShipOrderResult = {
  order: PublicOrder;
  /** True when the order was already shipped, so nothing was written. */
  replayed: boolean;
};

/** Ships one processing, packed order of the workspace and deducts its reserved stock, or replays an earlier shipment. */
export type OrderShipper = (request: ShipOrderRequest) => Promise<ShipOrderResult>;

export type DeliverOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type DeliverOrderResult = {
  order: PublicOrder;
  /** True when the order was already delivered, so nothing was written. */
  replayed: boolean;
};

/** Marks one shipped order of the workspace delivered, or replays an earlier delivery. Stock is not touched. */
export type OrderDeliverer = (request: DeliverOrderRequest) => Promise<DeliverOrderResult>;

export type ProcessOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type ProcessOrderResult = {
  order: PublicOrder;
  /** True when the order was already processing, so nothing was written. */
  replayed: boolean;
};

/** Moves one confirmed order of the workspace to processing, or replays an earlier move. Stock and fulfilment are not touched. */
export type OrderProcessor = (request: ProcessOrderRequest) => Promise<ProcessOrderResult>;

export type PackOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
  /** The order version the caller last saw; the step applies only at exactly this version, and a retry only at this version plus one. */
  expectedVersion: number;
};

export type PackOrderResult = {
  order: PublicOrder;
  /** True when the order was already packed, so nothing was written. */
  replayed: boolean;
};

/** Packs one processing order of the workspace, or replays an earlier pack. Stock is not touched. */
export type OrderPacker = (request: PackOrderRequest) => Promise<PackOrderResult>;

export type UnpackOrderRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
  /** The order version the caller last saw; the step applies only at exactly this version, and a retry only at this version plus one. */
  expectedVersion: number;
};

export type UnpackOrderResult = {
  order: PublicOrder;
  /** True when the order was already unpacked, so nothing was written. */
  replayed: boolean;
};

/** Moves one packed, processing order of the workspace back to unfulfilled, or replays an earlier unpack. Stock is not touched. */
export type OrderUnpacker = (request: UnpackOrderRequest) => Promise<UnpackOrderResult>;

export type ReturnToOriginRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type ReturnToOriginResult = {
  order: PublicOrder;
  /** True when the parcel was already marked returned to origin, so nothing was written. */
  replayed: boolean;
};

/** Marks one shipped order of the workspace returned to origin (fulfilment only), or replays an earlier mark. Stock and payments are not touched. */
export type OrderReturnedToOriginMarker = (
  request: ReturnToOriginRequest
) => Promise<ReturnToOriginResult>;

export type ReturnStepRequest = {
  workspaceId: string;
  /** The signed-in session account; when present, the acting member row must belong to it. */
  userId?: string;
  /** The acting member's id; it must be an active member of the workspace. */
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};

export type ReturnStepResult = {
  order: PublicOrder;
  /** True when the return was already in the target status, so nothing was written. */
  replayed: boolean;
};

/** Records a customer return request on one delivered or returned-to-origin order, or replays it. Stock and payments are not touched. */
export type OrderReturnRequester = (request: ReturnStepRequest) => Promise<ReturnStepResult>;

/** Approves a requested return of one order, or replays the approval. Nothing is received, restocked or refunded. */
export type OrderReturnApprover = (request: ReturnStepRequest) => Promise<ReturnStepResult>;

/** Rejects a requested return of one order, or replays the rejection. Rejected is terminal. */
export type OrderReturnRejecter = (request: ReturnStepRequest) => Promise<ReturnStepResult>;

/** Marks an approved return received, or replays the receipt. Nothing is restocked or refunded and the order status is not changed. */
export type OrderReturnReceiver = (request: ReturnStepRequest) => Promise<ReturnStepResult>;

/** Closes a received return, or replays the close. Nothing is restocked or refunded and the order status is not changed. */
export type OrderReturnCloser = (request: ReturnStepRequest) => Promise<ReturnStepResult>;

export type RestockReturnRequest = ReturnStepRequest & {
  /** The inspected lines and the units to put back, already validated by the request schema. */
  lines: readonly { orderItemId: string; quantity: number }[];
};

export type RestockReturnResult = {
  order: PublicOrder;
  /** The restock now recorded for each requested line. */
  restocked: { orderItemId: string; quantity: number }[];
  /** True when every requested line was already restocked with the same quantity, so nothing was written. */
  replayed: boolean;
};

/** Restocks inspected goods of a received return, once per line, or replays an identical earlier restock. Order status, fulfilment, return status and payments are not touched. */
export type OrderReturnRestocker = (request: RestockReturnRequest) => Promise<RestockReturnResult>;
