import { createHash } from 'node:crypto';

import { verifyHmacSha256Signature } from '../../../../webhooks/utils';
import { EVENT } from '../../../inbox/provider/providerEvents';
import { RECEIPT_SOURCE } from './constants';
import { parseInstagram } from './instagramWebhookParser';
import type {
  InstagramChannelRoute,
  InstagramReceiptDrop,
  InstagramReceiptResult,
  InstagramReceiptRow,
} from './types';

// Key a receipt exactly like the WhatsApp path so the shared unique index dedupes redeliveries.
function idempotencyKey(channelId: string, ref: string, type: string) {
  return createHash('sha256')
    .update(JSON.stringify([RECEIPT_SOURCE, channelId, ref, type, null]))
    .digest('hex');
}

/**
 * Verify a signed Instagram webhook body and prepare receipt rows without touching a database.
 * The signature covers the original bytes and fails closed. Tenant keys come only from the
 * supplied Instagram channel registry, never from the payload; unknown or disconnected accounts
 * produce no row. Persisting the rows belongs to the shared ingestion path (staged separately).
 */
export function verifyAndMapInstagramReceipts(input: {
  raw: Uint8Array;
  signature: string | undefined;
  secret: string | undefined;
  channels: readonly InstagramChannelRoute[];
}): InstagramReceiptResult {
  if (!input.secret?.trim() || !verifyHmacSha256Signature(input.raw, input.secret, input.signature))
    return { ok: false, reason: 'bad_signature' };
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.raw));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!body || typeof body !== 'object' || !('object' in body) || body.object !== 'instagram')
    return { ok: false, reason: 'unsupported_event' };
  let parsed: ReturnType<typeof parseInstagram>;
  try {
    parsed = parseInstagram(body);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }

  const routes = new Map(
    input.channels.filter((c) => c.type === 'instagram').map((c) => [c.providerIdentityRef, c])
  );
  const rows = new Map<string, InstagramReceiptRow>();
  const dropped: InstagramReceiptDrop[] = [];
  for (const event of parsed.events) {
    const { route, ref, payload } = EVENT.parse(event);
    const channel = routes.get(route);
    if (!channel) {
      dropped.push('unknown_channel');
      continue;
    }
    if (channel.status === 'disconnected') {
      dropped.push('channel_disconnected');
      continue;
    }
    const key = idempotencyKey(channel.id, ref, payload.type);
    rows.set(key, {
      workspaceId: channel.workspaceId,
      channelId: channel.id,
      source: RECEIPT_SOURCE,
      providerEventRef: ref,
      eventType: payload.type,
      payloadRedacted: payload,
      idempotencyKey: key,
    });
  }
  return { ok: true, plan: { rows: [...rows.values()], dropped, ignored: parsed.ignored } };
}
