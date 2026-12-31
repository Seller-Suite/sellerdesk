import { AuditAction } from '@repo/contracts';
import { auditEvents } from '@repo/database';

import {
  authorizeActor,
  cancelOpenAttemptsForChannel,
  disconnectChannelRow,
  lockWhatsappChannel,
} from './attempts';
import { ChannelNotFoundError, ConnectForbiddenError } from './errors';
import type { WhatsAppConnectDependencies } from './types';

/**
 * Disconnects a WhatsApp channel for a freshly authorized actor. One transaction locks the channel, drops its
 * credentials, advances its generation, cancels only the still-open tickets that target it, and records who did it.
 * An in-flight reconnect can then no longer commit over the disconnect, but an attempt that is `calling_provider` or
 * `unknown` is left as it is: a local disconnect cannot cancel what the provider may already have done.
 */
export async function disconnectWhatsAppChannel(
  { db }: Pick<WhatsAppConnectDependencies, 'db'>,
  {
    workspaceId,
    memberId,
    actorUserId,
    channelId,
  }: { workspaceId: string; memberId: string; actorUserId: string; channelId: string }
) {
  await db.transaction(async (tx) => {
    const channel = await lockWhatsappChannel(tx, workspaceId, channelId);
    if (!channel) throw new ChannelNotFoundError();
    if (!(await authorizeActor(tx, { workspaceId, memberId, actorUserId, lock: true }))) {
      throw new ConnectForbiddenError();
    }
    await disconnectChannelRow(tx, workspaceId, channelId);
    await cancelOpenAttemptsForChannel(tx, { workspaceId, channelId });
    await tx.insert(auditEvents).values({
      workspaceId,
      actorUserId,
      actorMemberId: memberId,
      action: AuditAction.CHANNEL_DISCONNECTED,
      targetType: 'channel',
      targetId: channelId,
      metadata: { channelType: 'whatsapp' },
    });
  });
}
