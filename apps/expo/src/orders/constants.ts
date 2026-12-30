import type { ListOrdersQuery } from '@repo/contracts';

// Exact server-side queue filters; every label describes the state actually returned, not a derived payment obligation.
export const ORDER_QUEUES = [
  { label: 'To confirm', filters: { status: 'new' } },
  { label: 'To process', filters: { status: 'confirmed' } },
  { label: 'To pack', filters: { status: 'processing', fulfilmentStatus: 'unfulfilled' } },
  { label: 'To ship', filters: { status: 'processing', fulfilmentStatus: 'packed' } },
  { label: 'In transit', filters: { status: 'shipped', fulfilmentStatus: 'shipped' } },
  { label: 'Return requests', filters: { returnStatus: 'requested' } },
  { label: 'Approved returns', filters: { returnStatus: 'approved' } },
  { label: 'Received returns', filters: { returnStatus: 'received' } },
  { label: 'Unpaid', filters: { paymentStatus: 'unpaid' } },
  { label: 'Partially paid', filters: { paymentStatus: 'partially_paid' } },
] as const satisfies readonly {
  label: string;
  filters: Pick<ListOrdersQuery, 'status' | 'fulfilmentStatus' | 'returnStatus' | 'paymentStatus'>;
}[];

export type OrderQueue = (typeof ORDER_QUEUES)[number];

/** Statuses that mean the server refused the private read, as opposed to a transient failure. */
export const ORDER_READ_REFUSAL_STATUSES: readonly number[] = [401, 403, 404];
