import type { Permission } from '@repo/contracts';

/** The signed-in user, session, workspace and conversation a visit is bound to; the server re-checks all of them. */
export type AiCopilotVisitScope = {
  scopeKey: string;
  workspaceId: string;
  conversationId: string;
  permissions: readonly Permission[];
};

/** How a request failed, for the message and whether asking again can help. */
export type AiCopilotFailure = { message: string; retryable: boolean };

/** Writes text to the clipboard; injectable so tests never touch the real one. */
export type CopyText = (text: string) => Promise<void>;
