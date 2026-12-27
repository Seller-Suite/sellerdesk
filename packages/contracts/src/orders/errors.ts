import type { OrderErrorCode } from './types';

/** A domain rule failure carrying a stable code the API slice can map to a response. */
export class OrderDomainError extends Error {
  readonly code: OrderErrorCode;

  constructor(code: OrderErrorCode, message: string) {
    super(message);
    this.name = 'OrderDomainError';
    this.code = code;
  }
}
