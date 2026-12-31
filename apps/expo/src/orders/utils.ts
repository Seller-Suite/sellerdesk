import { ApiError } from '@repo/api-client';

import { ORDER_READ_REFUSAL_STATUSES } from './constants';

/** Displays integer minor units as the currency returned by the server. */
export function formatOrderMoney(currency: string, minor: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100);
}

/** Formats server enum labels without changing their semantics. */
export function formatOrderStatus(value: string): string {
  const label = value.replace(/_/g, ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** True only for a real read refusal (401, 403 or 404); aborts and transient failures are not refusals. */
export function isOrderReadRefusal(error: unknown): boolean {
  return error instanceof ApiError && ORDER_READ_REFUSAL_STATUSES.includes(error.status);
}

/** Raised when a read is requested or returns after its instance or authorization visit was retired. */
export class StaleOrdersReadError extends Error {
  constructor() {
    super('Orders read retired.');
    this.name = 'StaleOrdersReadError';
  }
}
