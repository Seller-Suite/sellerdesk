import type {
  AssignConversationInput,
  AssignConversationResult,
  Permission,
} from '@repo/contracts';
import type { Database } from '@repo/database';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../middleware/types';

/** A database transaction handle, as the Drizzle client passes it to a transaction callback. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** What a committed assignment change tells the optional realtime hook; it carries ids only. */
export type AssignmentChangeHint = {
  workspaceId: string;
  conversationId: string;
  actorMemberId: string;
  assigneeMemberId: string | null;
  previousAssigneeMemberId: string | null;
};

/** Who is acting, as the server resolved it from the session; none of it comes from the request body. */
export type AssignmentActor = {
  /** The authenticated account; the member row must still belong to exactly this user. */
  userId: string;
  memberId: string;
  /** The permissions the route's membership snapshot claimed; the database role can only narrow them. */
  claimedPermissions: readonly Permission[];
};

export type AssignmentReadInput = AssignmentActor & { conversationId: string };

export type AssignmentChangeInput = AssignmentActor &
  AssignConversationInput & { conversationId: string };

/** A committed change as the service reports it: the public result plus the id-only fact the realtime hint needs. */
export type AssignmentChangeOutcome = {
  result: AssignConversationResult;
  previousAssigneeMemberId: string | null;
};

export type AssignmentDependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** Called after commit only; a failure here never undoes the change. */
  onChange?: (hint: AssignmentChangeHint) => void | Promise<void>;
};
