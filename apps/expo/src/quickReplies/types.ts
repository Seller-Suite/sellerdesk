import type { QuickReplyReadAttempt } from '@repo/api-client';

export type QuickReplyDraftTarget = Readonly<{
  conversationId: string;
  /** Changes on every registration, even for the same conversation. */
  registration: object;
  getLiveRegistration: () => object | null;
  getConversationId: () => string | null;
  isCurrent: () => boolean;
  /** Owner's plain-text draft-only adapter. This component has no send operation. */
  insertText: (text: string) => void;
}>;
export type QuickReplyOpening = Readonly<{
  attempt: QuickReplyReadAttempt;
  /** A settings library has no draft target and is preview-only. */
  draft?: QuickReplyDraftTarget;
  isCurrent: () => boolean;
}>;
export type QuickReplyOpeningProof = Readonly<{
  getSnapshot: () => QuickReplyOpening | null;
  /** The canonical host synchronously publishes root, actor, workspace, connection and composer retirement. */
  subscribe: (listener: () => void) => () => void;
}>;
