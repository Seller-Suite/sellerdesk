import { INBOX_CHANNEL_ROSTER_MAX_LIMIT, type InboxChannelRosterItem } from '@repo/contracts';
import { inboxChannels as channels, type Database } from '@repo/database';
import { and, asc, eq, sql } from 'drizzle-orm';

import { encodeCursor } from '../cursor';
import { authorizeInboxActor } from '../repository';

import type { ChannelRosterKey, ChannelRosterReader } from './types';

// The roster is read in one read-only repeatable-read snapshot, so the actor check and the page share a point in time.
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/**
 * Reads one page of this workspace's channels for the inbox channel filter. The real session actor (bound user, active member
 * and workspace, current role, claimed inbox.read) is revalidated first, in the same snapshot as the page. Only the four public
 * fields are selected; no credential, provider identity or timestamp leaves this function except the opaque next cursor.
 */
export async function listChannelRoster(
  workspaceId: string,
  db: Database,
  reader: ChannelRosterReader,
  {
    limit = INBOX_CHANNEL_ROSTER_MAX_LIMIT,
    after,
  }: { limit?: number; after?: ChannelRosterKey } = {}
): Promise<{ items: InboxChannelRosterItem[]; cursor: string | null }> {
  const pageSize = Math.min(Math.max(Math.trunc(limit), 1), INBOX_CHANNEL_ROSTER_MAX_LIMIT);
  return db.transaction(async (tx) => {
    await authorizeInboxActor(workspaceId, tx, reader, 'inbox.read', { lock: false });
    const inWorkspace = eq(channels.workspaceId, workspaceId);
    const rows = await tx
      .select({
        id: channels.id,
        type: channels.type,
        displayName: channels.displayName,
        status: channels.status,
        createdAt: channels.createdAt,
      })
      .from(channels)
      .where(
        after
          ? and(
              inWorkspace,
              sql`(${channels.createdAt}, ${channels.id}) > (${after.t}::timestamptz, ${after.id}::uuid)`
            )
          : inWorkspace
      )
      .orderBy(asc(channels.createdAt), asc(channels.id))
      .limit(pageSize + 1);
    const page = rows.slice(0, pageSize);
    const last = page.at(-1);
    return {
      items: page.map(({ id, type, displayName, status }) => ({ id, type, displayName, status })),
      cursor:
        rows.length > pageSize && last ? encodeCursor({ t: last.createdAt, id: last.id }) : null,
    };
  }, SNAPSHOT);
}
