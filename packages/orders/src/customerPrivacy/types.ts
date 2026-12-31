import type { Permission } from '@repo/contracts';

/**
 * Who is reviewing which customer. `sessionId` and `sessionUserId` are the actual current session and the
 * user it belongs to, which must be `userId`; `ready` says the session, workspace selection and transport
 * are settled. Nothing is requested or kept without all of them.
 */
export type CustomerPrivacyTarget = {
  userId: string;
  sessionId: string;
  sessionUserId: string;
  workspaceId: string;
  permissions: readonly Permission[];
  customerId: string;
  ready: boolean;
  /** Optional staged exact canonical member/opening authority. The future root must supply actual
   * original-dispatch and monotonic connection proof; never infer a member from workspace. */
  actorProof?: Readonly<{
    memberId: string;
    epoch: number;
    isCurrent: () => boolean;
    subscribe: (listener: () => void) => () => void;
  }>;
};
