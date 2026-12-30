import { z } from 'zod';
import { DEFAULT_FULFILMENT_METHOD } from './constants';
import {
  orderDetailResponseSchema,
  orderStepResponseSchema,
  restockReturnResponseSchema,
} from './lifecycle';
import { orderDetailSchema, type OrderDetail } from './orderRead';
import { addressSnapshotSchema, publicOrderSchema, type PublicOrder } from './orders';

/** The order response contract a caller asks for; 1 is the original shape every client before fulfilment methods understands. */
export const ORDER_CONTRACT_VERSIONS = { LEGACY: 1, FULFILMENT_METHOD: 2 } as const;

export type OrderContractVersion =
  (typeof ORDER_CONTRACT_VERSIONS)[keyof typeof ORDER_CONTRACT_VERSIONS];

/** Media type a client sends in `Accept` to say it understands `fulfilmentMethod` and a null `shippingAddress`. `Accept` is CORS-safelisted, so asking costs no preflight and an older server ignores it. */
export const ORDER_CONTRACT_V2_MEDIA_TYPE = 'application/vnd.sellerdesk.orders.v2+json';

/** The `Accept` value the typed client sends on order requests. */
export const ORDER_CONTRACT_ACCEPT_VALUE = `${ORDER_CONTRACT_V2_MEDIA_TYPE}, application/json;q=0.9`;

/** Matches the order endpoints the contract applies to: /api/workspaces/<id>/orders and below. */
export const ORDER_CONTRACT_PATH_PATTERN = /\/workspaces\/[^/]+\/orders(?:\/|$)/;

/** Reads the contract from an `Accept` header: v2 only when it names the v2 media type with a non-zero quality, otherwise the legacy shape, so no unknown or absent header can reach new fields. */
export function resolveOrderContractVersion(acceptHeader: string | null | undefined) {
  const asksForV2 = (acceptHeader ?? '').split(',').some((range) => {
    const [mediaType = '', ...parameters] = range
      .split(';')
      .map((part) => part.trim().toLowerCase());
    const quality = parameters.find((parameter) => parameter.startsWith('q='));
    return mediaType === ORDER_CONTRACT_V2_MEDIA_TYPE && Number(quality?.slice(2) ?? 1) > 0;
  });
  return asksForV2 ? ORDER_CONTRACT_VERSIONS.FULFILMENT_METHOD : ORDER_CONTRACT_VERSIONS.LEGACY;
}

/** The public order exactly as it was before fulfilment methods: no method field and an address that is always present. */
export const legacyPublicOrderSchema = publicOrderSchema
  .omit({ fulfilmentMethod: true })
  .extend({ shippingAddress: addressSnapshotSchema });

export type LegacyPublicOrder = z.infer<typeof legacyPublicOrderSchema>;

/** The order detail exactly as it was before fulfilment methods. */
export const legacyOrderDetailSchema = orderDetailSchema
  .omit({ fulfilmentMethod: true })
  .extend({ shippingAddress: addressSnapshotSchema });

export type LegacyOrderDetail = z.infer<typeof legacyOrderDetailSchema>;

export const legacyOrderStepResponseSchema = z.strictObject({ order: legacyPublicOrderSchema });

export const legacyOrderDetailResponseSchema = z.strictObject({ order: legacyOrderDetailSchema });

export const legacyRestockReturnResponseSchema = restockReturnResponseSchema.extend({
  order: legacyPublicOrderSchema,
});

/** True when a legacy client can represent the order: only a courier order has the address the old shape requires. */
export function isLegacyRepresentable(order: PublicOrder): boolean {
  return order.fulfilmentMethod === DEFAULT_FULFILMENT_METHOD && order.shippingAddress !== null;
}

/** The order in the legacy shape, or null when it cannot be represented there; an address is never made up. */
export function toLegacyPublicOrder(order: PublicOrder): LegacyPublicOrder | null {
  const { fulfilmentMethod: _method, shippingAddress, ...rest } = order;
  if (!isLegacyRepresentable(order) || shippingAddress === null) {
    return null;
  }
  return legacyPublicOrderSchema.parse({ ...rest, shippingAddress });
}

/** The order detail in the legacy shape, or null when it cannot be represented there. */
export function toLegacyOrderDetail(order: OrderDetail): LegacyOrderDetail | null {
  const { fulfilmentMethod: _method, shippingAddress, ...rest } = order;
  if (!isLegacyRepresentable(order) || shippingAddress === null) {
    return null;
  }
  return legacyOrderDetailSchema.parse({ ...rest, shippingAddress });
}

/** Lifts a legacy order into the current shape; every order a server without fulfilment methods returns is a courier order. */
function fromLegacyOrder<T extends LegacyPublicOrder>(order: T) {
  return { ...order, fulfilmentMethod: DEFAULT_FULFILMENT_METHOD };
}

/** A step response from a server of either contract: the current shape, or the legacy one lifted to it. */
export const compatibleOrderStepResponseSchema = z.union([
  orderStepResponseSchema,
  legacyOrderStepResponseSchema.transform(({ order }) => ({ order: fromLegacyOrder(order) })),
]);

/** A detail response from a server of either contract. */
export const compatibleOrderDetailResponseSchema = z.union([
  orderDetailResponseSchema,
  legacyOrderDetailResponseSchema.transform(({ order }) => ({ order: fromLegacyOrder(order) })),
]);

/** A restock response from a server of either contract. */
export const compatibleRestockReturnResponseSchema = z.union([
  restockReturnResponseSchema,
  legacyRestockReturnResponseSchema.transform(({ order, restocked }) => ({
    order: fromLegacyOrder(order),
    restocked,
  })),
]);
