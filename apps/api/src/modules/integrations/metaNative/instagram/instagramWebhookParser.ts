import { z } from 'zod';

import type { ProviderEvent } from '../../../inbox/provider/providerEvents';
import {
  MAX_ATTACHMENTS,
  MAX_ENTRIES,
  MAX_EVENTS,
  MAX_ID_LENGTH,
  MAX_MESSAGE_ID_LENGTH,
  MAX_TEXT_LENGTH,
} from './constants';

const ID = z.string().min(1).max(MAX_ID_LENGTH).regex(/^\d+$/);
// Message and event reference ids: nonblank, whitespace-free, NUL-free and length bounded.
export const REF = z
  .string()
  .min(1)
  .max(MAX_MESSAGE_ID_LENGTH)
  .regex(/^\S+$/)
  .refine((v) => !v.includes('\0'));
const TEXT = z
  .string()
  .min(1)
  .max(MAX_TEXT_LENGTH)
  .refine((v) => v.trim().length > 0 && !v.includes('\0'));
const PARTICIPANT = z.object({ id: ID });
const PARTICIPANTS = z.object({
  sender: PARTICIPANT,
  recipient: PARTICIPANT,
  // Instagram messaging timestamps are milliseconds, not WhatsApp seconds.
  timestamp: z.int().min(1_000_000_000_000).max(9_999_999_999_999),
});
const MESSAGE = z.object({
  mid: REF,
  text: TEXT.optional(),
  is_echo: z.boolean().optional(),
  is_self: z.boolean().optional(),
  is_deleted: z.boolean().optional(),
  is_replay: z.boolean().optional(),
  is_self_reply: z.boolean().optional(),
  attachments: z.array(z.unknown()).max(MAX_ATTACHMENTS).optional(),
  admin_text: z.unknown().optional(),
  handoff_reason: z.unknown().optional(),
});
const POSTBACK = z.object({
  mid: REF,
  title: TEXT,
  payload: TEXT.optional(),
});
// Only inspect known leaves; unrelated provider metadata never enters normalized events.
const MESSAGING = z.object({
  sender: z.unknown().optional(),
  recipient: z.unknown().optional(),
  timestamp: z.unknown().optional(),
  message: z.unknown().optional(),
  postback: z.unknown().optional(),
  read: z.unknown().optional(),
  reaction: z.unknown().optional(),
  message_edit: z.unknown().optional(),
  delivery: z.unknown().optional(),
  is_self: z.unknown().optional(),
});
const ENTRY = z
  .object({
    id: ID,
    messaging: z.array(MESSAGING).max(MAX_EVENTS).optional(),
    changes: z.array(z.unknown()).max(MAX_EVENTS).optional(),
  })
  .refine((item) => item.messaging !== undefined || item.changes !== undefined);
const ENVELOPE = z.object({
  object: z.literal('instagram'),
  entry: z.array(ENTRY).max(MAX_ENTRIES),
});

type IgnoreReason =
  | 'unsupported_change'
  | 'unsupported_event'
  | 'unverified_read'
  | 'unverified_unsend'
  | 'unsupported_media'
  | 'unsupported_message'
  | 'unsupported_postback'
  | 'replayed_or_self_reply';

type ParsedInstagram = {
  events: ProviderEvent[];
  ignored: IgnoreReason[];
};

// Route exclusively by the entry account. Infer direction from exactly one matching participant;
// an echo marker may only corroborate that direction, never override it.
function participants(route: string, raw: unknown, echoMarker?: boolean, selfMarker?: boolean) {
  const { sender, recipient, timestamp } = PARTICIPANTS.parse(raw);
  const echo = sender.id === route;
  const inbound = recipient.id === route;
  if (
    echo === inbound ||
    (echoMarker !== undefined && echoMarker !== echo) ||
    (selfMarker === true && !echo)
  ) {
    throw new Error('Invalid Instagram message routing');
  }
  return { echo, timestamp, identityRef: echo ? recipient.id : sender.id };
}

// Build only an allowlisted text message; the postback payload is never interpreted as an action.
function normalized(
  route: string,
  ref: string,
  content: string,
  context: ReturnType<typeof participants>
): ProviderEvent {
  return {
    route,
    ref,
    payload: {
      type: context.echo ? 'echo_message' : 'inbound_message',
      identityRef: context.identityRef,
      aliases: [],
      timestamp: context.timestamp,
      parts: [{ kind: 'text', content }],
    },
  };
}

// Recognize mutually exclusive message/postback/read/reaction shapes without treating other
// notification types as customer messages.
function normalizeEvent(
  route: string,
  raw: z.infer<typeof MESSAGING>
): ProviderEvent | IgnoreReason {
  const knownTypes = ['message', 'postback', 'read', 'reaction', 'message_edit', 'delivery'].filter(
    (key) => Object.hasOwn(raw, key)
  );
  if (knownTypes.length > 1) throw new Error('Ambiguous Instagram event');
  const kind = knownTypes[0];
  if (kind === 'read') return 'unverified_read';
  if (kind === 'message') {
    const message = MESSAGE.parse(raw.message);
    const context = participants(route, raw, message.is_echo, message.is_self);
    if (message.is_deleted) return 'unverified_unsend';
    if (message.is_replay || message.is_self_reply) return 'replayed_or_self_reply';
    if (message.admin_text !== undefined || message.handoff_reason !== undefined)
      return 'unsupported_message';
    if (message.attachments?.length) return 'unsupported_media';
    if (message.text === undefined) return 'unsupported_message';
    return normalized(route, message.mid, message.text, context);
  }
  if (kind === 'postback') {
    const postback = POSTBACK.parse(raw.postback);
    const selfMarker = z.boolean().optional().parse(raw.is_self);
    const context = participants(route, raw, undefined, selfMarker);
    if (context.echo) return 'unsupported_postback';
    return normalized(route, postback.mid, postback.title, context);
  }
  return 'unsupported_event';
}

/**
 * Pure META-12 groundwork, not a live provider. Normalize only one-to-one message text,
 * account-originated echoes, and user postback titles with stable provider message IDs.
 * See https://developers.facebook.com/docs/graph-api/webhooks/reference/instagram/
 * and https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog/
 * for message/postback fields including postback mid. Verify the exact Instagram Login
 * delivery envelope with synthetic and approved provider fixtures before activation (SP-03).
 * Read/unsend/media/replays remain disabled until the persistence and SP-03 gates are resolved.
 * No tenant lookups, signature verification, deduplication, or persistence occurs here.
 */
export function parseInstagram(body: unknown): ParsedInstagram {
  const { entry } = ENVELOPE.parse(body);
  const count = entry.reduce(
    (total, item) => total + (item.messaging?.length ?? 0) + (item.changes?.length ?? 0),
    0
  );
  if (count > MAX_EVENTS) throw new Error('Instagram webhook batch exceeds event limit');

  const events: ProviderEvent[] = [];
  const ignored: IgnoreReason[] = [];
  for (const item of entry) {
    for (let i = 0; i < (item.changes?.length ?? 0); i++) ignored.push('unsupported_change');
    for (const raw of item.messaging ?? []) {
      const event = normalizeEvent(item.id, raw);
      if (typeof event === 'string') ignored.push(event);
      else events.push(event);
    }
  }
  return { events, ignored };
}
