import { createHash, randomBytes } from 'node:crypto';

/** Creates a single-use ticket: 32 random bytes as base64url, which is 43 characters. */
export function createConnectTicket() {
  return randomBytes(32).toString('base64url');
}

/** Hashes a ticket for storage and lookup; the plaintext is never persisted. */
export function hashConnectTicket(ticket: string) {
  return createHash('sha256').update(ticket).digest('hex');
}
