import { createHash } from 'node:crypto';
import type { Message } from './types';

type CanonicalContent =
  | { kind: 'text'; content: string }
  | { kind: 'template'; content: string; name: string; language: string; params?: string[] };

// Build the one payload shape that is both queued for the provider and hashed for replay checks.
export function canonicalPayload(input: CanonicalContent) {
  return input.kind === 'template'
    ? {
        name: input.name,
        language: input.language,
        content: input.content,
        params: input.params ?? [],
      }
    : { content: input.content };
}

// Hash the request with ids in lowercase, so a UUID sent in another case is the same request.
export function canonicalHash(
  conversationId: string,
  memberId: string,
  kind: Message['kind'],
  isPrivate: boolean,
  payload: object
) {
  return legacyHash(conversationId.toLowerCase(), memberId.toLowerCase(), kind, isPrivate, payload);
}

// Hash exactly the supplied strings, as hashes stored before ids were normalised were computed.
function legacyHash(
  conversationId: string,
  memberId: string,
  kind: Message['kind'],
  isPrivate: boolean,
  payload: object
) {
  return createHash('sha256')
    .update(JSON.stringify([conversationId, memberId, kind, isPrivate, payload]))
    .digest('hex');
}

// Accept a stored hash made with normalised ids or with the ids as originally supplied.
export function hashMatches(
  stored: string | null,
  conversationId: string,
  memberId: string,
  kind: Message['kind'],
  isPrivate: boolean,
  payload: object
) {
  return (
    stored !== null &&
    (stored === canonicalHash(conversationId, memberId, kind, isPrivate, payload) ||
      stored === legacyHash(conversationId, memberId, kind, isPrivate, payload))
  );
}
