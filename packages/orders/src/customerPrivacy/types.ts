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
};
