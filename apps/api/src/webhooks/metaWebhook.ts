import { createHash } from 'node:crypto';
import {
  inboxChannels as channels,
  inboxWebhookEvents as receipts,
  type Database,
} from '@repo/database';
import { and, eq, inArray, asc } from 'drizzle-orm';
import { Hono } from 'hono';
import type { InboxProvider } from '../modules/inbox/provider/inboxProvider';
import type { ProviderEvent } from '../modules/inbox/provider/providerEvents';
import type { RequestContext } from '../middleware/types';

export type Receiver = { db: Database; provider: InboxProvider; maxBytes?: number };

// Enforce the cap on streamed bytes even without a trustworthy Content-Length.
async function readBody(request: Request, limit: number) {
  if (Number(request.headers.get('content-length')) > limit) return;
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        return;
      }
      chunks.push(value);
    }
  return Buffer.concat(chunks, size);
}

// Use a closed set of diagnostics without request context, identifiers or exceptions.
function rejected(
  reason:
    | 'unknown_channel'
    | 'channel_disconnected'
    | 'too_large'
    | 'invalid_json'
    | 'bad_signature'
    | 'unsupported_event'
    | 'persist_failed'
) {
  console.warn('inbox.webhook.rejected', { reason });
}

// Resolve tenant keys exclusively from the channel registry and commit the whole POST together.
async function persist(db: Database, events: ProviderEvent[]) {
  if (!events.length) return 0;
  return db.transaction(async (tx) => {
    const routes = await tx
      .select({
        id: channels.id,
        workspaceId: channels.workspaceId,
        route: channels.providerIdentityRef,
        status: channels.status,
      })
      .from(channels)
      .where(
        and(
          eq(channels.type, 'whatsapp'),
          inArray(channels.providerIdentityRef, [...new Set(events.map((e) => e.route))])
        )
      )
      .orderBy(asc(channels.id))
      .for('share');
    const lookup = new Map(routes.map((c) => [c.route, c]));
    const rows: (typeof receipts.$inferInsert)[] = [];
    for (const { route, ref, payload } of events) {
      const channel = lookup.get(route);
      if (!channel || channel.status === 'disconnected') {
        rejected(channel ? 'channel_disconnected' : 'unknown_channel');
        continue;
      }
      const key = [
        'whatsapp',
        channel.id,
        ref,
        payload.type,
        payload.type === 'message_status' ? payload.status : null,
      ];
      rows.push({
        workspaceId: channel.workspaceId,
        channelId: channel.id,
        source: 'whatsapp',
        providerEventRef: ref,
        eventType: payload.type,
        payloadRedacted: payload,
        idempotencyKey: createHash('sha256').update(JSON.stringify(key)).digest('hex'),
      });
    }
    let committed = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const inserted = await tx
        .insert(receipts)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing({ target: [receipts.workspaceId, receipts.idempotencyKey] })
        .returning({ id: receipts.id });
      committed += inserted.length;
    }
    return committed;
  });
}

// Expose only exact product paths outside workspace session middleware.
export function metaWebhook(receiver?: Receiver) {
  const router = new Hono<RequestContext>();
  for (const source of ['whatsapp', 'instagram'] as const) {
    const path = '/' + source;
    router.get(path, (c) => {
      const q = c.req.query();
      const challenge = q['hub.challenge'];
      return challenge && receiver?.provider.verifyChallenge(q['hub.mode'], q['hub.verify_token'])
        ? c.text(challenge)
        : c.body(null, 403);
    });
    router.post(path, async (c) => {
      if (!receiver) return c.body(null, 401);
      try {
        const raw = await readBody(c.req.raw, receiver.maxBytes ?? 2097152);
        if (!raw) {
          rejected('too_large');
          return c.body(null, 413);
        }
        const result = receiver.provider.verifyAndParseWebhook(
          source,
          raw,
          c.req.header('x-hub-signature-256')
        );
        if (typeof result === 'string') {
          rejected(result === 'not_ready' ? 'unsupported_event' : result);
          return c.body(
            null,
            result === 'not_ready'
              ? 503
              : result === 'bad_signature'
                ? 401
                : result === 'invalid_json'
                  ? 400
                  : 200
          );
        }
        if (source === 'instagram') return c.body(null, 503);
        // Only committed new receipts count; retries and duplicate deliveries do not.
        const committed = await persist(receiver.db, result);
        if (committed) console.info('inbox.webhook.received', { count: committed });
        return c.body(null, 200);
      } catch {
        rejected('persist_failed');
        return c.body(null, 503);
      }
    });
  }
  return router;
}
