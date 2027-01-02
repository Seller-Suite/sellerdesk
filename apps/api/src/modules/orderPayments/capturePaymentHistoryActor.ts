import { isWorkspaceRole, roleHasPermission, WorkspaceStatus } from '@repo/contracts';
import { sessions, users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { AuthSessionReader } from '../auth/types';
import type { PaymentHistoryActorCapture } from './types';

const signedSession = z.object({
  user: z.object({ id: z.uuid() }),
  session: z.object({ id: z.uuid(), userId: z.uuid(), token: z.string().min(1) }),
});

/** Authenticate the original signed credential before the history read. Release the resulting
 * page only after one current database statement proves the entire actor together. No session
 * token is a query parameter, response field, or error detail. The reader never refreshes it. */
export function createPaymentHistoryActorCapture(
  db: Database,
  getSession: AuthSessionReader
): PaymentHistoryActorCapture {
  return async (headers, expectedUserId) => {
    const verified = signedSession.safeParse(
      await getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } })
    );
    if (
      !verified.success ||
      verified.data.user.id !== expectedUserId ||
      verified.data.session.userId !== expectedUserId
    )
      return null;
    const { id, token } = verified.data.session;
    return {
      async verify({ workspaceId, memberId, role }) {
        const [actor] = await db
          .select({
            token: sessions.token,
            memberId: workspaceMembers.id,
            role: workspaceMembers.role,
            workspaceId: workspaces.id,
          })
          .from(sessions)
          .innerJoin(users, eq(users.id, sessions.userId))
          .leftJoin(
            workspaceMembers,
            and(
              eq(workspaceMembers.userId, users.id),
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.id, memberId),
              isNull(workspaceMembers.removedAt)
            )
          )
          .leftJoin(
            workspaces,
            and(
              eq(workspaces.id, workspaceMembers.workspaceId),
              eq(workspaces.status, WorkspaceStatus.ACTIVE)
            )
          )
          .where(
            and(
              eq(sessions.id, id),
              eq(sessions.userId, expectedUserId),
              gt(sessions.expiresAt, sql`statement_timestamp()`)
            )
          );
        if (!actor || actor.token !== token) return 'no_session';
        if (
          actor.memberId !== memberId.toLowerCase() ||
          actor.workspaceId !== workspaceId.toLowerCase()
        )
          return 'no_member';
        if (
          !actor.role ||
          !isWorkspaceRole(actor.role) ||
          actor.role !== role ||
          !roleHasPermission(actor.role, 'orders.read')
        )
          return 'forbidden';
        return 'active';
      },
    };
  };
}
