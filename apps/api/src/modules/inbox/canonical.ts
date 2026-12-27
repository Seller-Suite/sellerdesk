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

// Hash the sender, conversation, privacy mode and payload so a replay or retry can be proven identical.
export function canonicalHash(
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
