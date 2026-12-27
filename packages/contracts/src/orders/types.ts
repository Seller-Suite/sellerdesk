import type {
  ORDER_ERROR_CODES,
  ORDER_FULFILMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUSES,
  STOCK_MOVEMENT_KINDS,
} from './constants';

export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];
export type OrderFulfilmentStatus = (typeof ORDER_FULFILMENT_STATUSES)[number];
export type OrderReturnStatus = (typeof ORDER_RETURN_STATUSES)[number];
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];
export type OrderErrorCode = (typeof ORDER_ERROR_CODES)[keyof typeof ORDER_ERROR_CODES];

/** The three independent state machines of one order; payment is derived from the ledger. */
export type OrderStates = {
  status: OrderStatus;
  fulfilmentStatus: OrderFulfilmentStatus;
  returnStatus: OrderReturnStatus;
};

/** One recorded stock change for an order line. */
export type StockMovement = {
  orderId: string;
  lineId: string;
  kind: StockMovementKind;
  quantity: number;
  /** Required and true for a restock: returned goods are put back only after inspection. */
  inspected?: boolean;
};
