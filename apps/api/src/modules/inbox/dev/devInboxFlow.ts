// Synthetic inbox fixtures for in-process tests only. Nothing here opens a network connection or starts a server: a signed
// synthetic delivery is handed to an in-process receiver, and only receipts this module created are applied.
import { createHmac, randomUUID } from 'node:crypto';
import { WorkspaceStatus } from '@repo/contracts';
import { inboxChannels, users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { drainOne, type ClaimScope } from '../loops/webhookDrain';

const MAX_DRAIN_ATTEMPTS = 5;
// Unread counts only messages stamped after the channel connected, so the synthetic channel connects a little in the past.
const CONNECTED_BEFORE_NOW_MS = 60_000;
export const DEV_CHANNEL_NAME = 'Local synthetic WhatsApp';
export const DEV_WEBHOOK_PATH = '/webhooks/meta/whatsapp';

export type SeededChannel = {
  workspaceId: string;
  channelId: string;
  phoneNumberId: string;
  created: boolean;
};

// A synthetic WhatsApp "messages" change shaped like the documented envelope; it carries no real customer data.
export function buildSyntheticWhatsappBody(options: {
  phoneNumberId: string;
  from: string;
  text: string;
  messageId?: string;
  timestampSeconds?: number;
}): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: options.phoneNumberId },
              contacts: [{ wa_id: options.from }],
              messages: [
                {
                  id: options.messageId ?? `wamid.local-${randomUUID()}`,
                  from: options.from,
                  timestamp: String(options.timestampSeconds ?? Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: options.text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

// Signs the exact bytes that will be sent, as Meta does with the app secret.
export function signWebhookBody(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

// Finds the local user and their workspace, then makes sure that workspace has one synthetic connected channel. Safe to repeat.
export async function seedLocalChannel(
  db: Database,
  options: { email: string; workspaceId?: string }
): Promise<SeededChannel> {
  const [member] = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(users)
    .innerJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(users.email, options.email.toLowerCase()),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE),
        options.workspaceId ? eq(workspaceMembers.workspaceId, options.workspaceId) : undefined
      )
    )
    .orderBy(asc(workspaceMembers.createdAt))
    .limit(1);
  if (!member) {
    throw new Error(
      'No active workspace found for that email. Sign in and create a business first.'
    );
  }
  const phoneNumberId = `dev-local-${member.workspaceId.slice(0, 8)}`;
  const inserted = await db
    .insert(inboxChannels)
    .values({
      workspaceId: member.workspaceId,
      type: 'whatsapp',
      providerIdentityRef: phoneNumberId,
      displayName: DEV_CHANNEL_NAME,
      status: 'connected',
      isCoexistence: true,
      connectedAt: new Date(Date.now() - CONNECTED_BEFORE_NOW_MS),
    })
    .onConflictDoNothing()
    .returning({ id: inboxChannels.id });
  const [channel] = await db
    .select({ id: inboxChannels.id, workspaceId: inboxChannels.workspaceId })
    .from(inboxChannels)
    .where(
      and(eq(inboxChannels.type, 'whatsapp'), eq(inboxChannels.providerIdentityRef, phoneNumberId))
    );
  if (!channel || channel.workspaceId !== member.workspaceId) {
    throw new Error('The synthetic channel reference belongs to another workspace.');
  }
  return {
    workspaceId: member.workspaceId,
    channelId: channel.id,
    phoneNumberId,
    created: inserted.length > 0,
  };
}

// Hands one signed synthetic delivery to an in-process receiver (for example a Hono app under test) and reports the HTTP status it
// answered with. It takes no URL and has no network client, so it cannot reach any server, local or remote.
export async function deliverSyntheticMessage(options: {
  receiver: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
  appSecret: string;
  body: string;
}): Promise<number> {
  const response = await options.receiver.request(DEV_WEBHOOK_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': signWebhookBody(options.appSecret, options.body),
    },
    body: options.body,
  });
  return response.status;
}

// Applies only the receipt this helper just created, through the same drain the loop uses, and never any other receipt.
export async function drainReceipts(db: Database, only: ClaimScope): Promise<number> {
  let drained = 0;
  while (drained < MAX_DRAIN_ATTEMPTS && (await drainOne(db, only))) drained += 1;
  return drained;
}
