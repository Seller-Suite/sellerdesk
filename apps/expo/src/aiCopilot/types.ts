import type { Permission } from '@repo/contracts';
import type { ApiError } from '@repo/api-client';

import type {
  CapabilityConnectionProof,
  useWorkspaceWriteCapabilities,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

/** Authoritative host connectivity: null while unavailable, and a never-reused number for each recovery. */
export type AiCopilotConnectionProof = CapabilityConnectionProof;

/** Exact actual Inbox child opening. A mounted adapter must supply this together with connection proof. */
export type AiCopilotThreadAuthority = Readonly<{
  userId: string;
  sessionId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  onRefusal: (error: ApiError) => void;
}>;

/** Current canonical server membership snapshot and its live visit check, not a guessed workspace-list member. */
export type AiCopilotActorProof = Pick<
  ReturnType<typeof useWorkspaceWriteCapabilities>,
  'capability' | 'isCurrent'
>;

/** The signed-in user, session, workspace and conversation a visit is bound to; the server re-checks all of them. */
export type AiCopilotVisitScope = {
  scopeKey: string;
  workspaceId: string;
  memberId: string;
  conversationId: string;
  permissions: readonly Permission[];
};

/** How a request failed, for the message and whether asking again can help. */
export type AiCopilotFailure = { message: string; retryable: boolean };

/** Writes text to the clipboard; injectable so tests never touch the real one. */
export type CopyText = (text: string) => Promise<void>;

/** One opening of the assistant dialog: the live identity it was opened under, and its own id. */
export type AiCopilotOpening = {
  scopeKey: string;
  /** The connection source generation and number it was opened under. */
  connectionKey: string;
  openingId: string;
};

/** The live actor, session, client, workspace selection, grants and conversation, as one comparable key. */
export type AiCopilotIdentity = {
  /** Identifies user, session, client, workspace, member, grants and conversation; null until the identity is coherent. */
  scopeKey: string | null;
  /** Explicitly settled signed-out session; an unsettled missing snapshot is not evidence of logout. */
  signedOut: boolean;
  /** The connection source generation and reported number when this identity was read; a new source changes it even at the same number. */
  connectionKey: string;
  /** True while the session and workspace selection are settled and coherent. */
  ready: boolean;
  /** True when the selected workspace grants everything the assistant needs. */
  authorized: boolean;
  /** Rechecks the original canonical proof against its live controller immediately before acting. */
  isProofCurrent: () => boolean;
  workspaceId: string | undefined;
  memberId: string | undefined;
  permissions: readonly Permission[];
};
