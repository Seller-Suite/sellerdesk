import type { CreateProductRecoveryPort } from './types';

/**
 * The default port. The typed SDK for operation recovery prepare, status, fence and registered create is
 * built separately and is not wired here, so this returns no port and the create flow stays unavailable.
 * Replace it only with the reviewed SDK adapter; never with a bare idempotency-key sender.
 */
export const createProductRecoveryPort: CreateProductRecoveryPort = () => null;
