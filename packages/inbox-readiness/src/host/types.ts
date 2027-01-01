import type { ApiClient } from '@repo/api-client';
import type { Permission, ReceiptHealth, WorkspaceWriteCapabilities } from '@repo/contracts';

/** The parts of the auth session the host reads; the app passes the session hook's result as it is. */
export type ReadinessSessionState = {
  isPending: boolean;
  isRefetching?: boolean;
  error?: unknown;
  data?: { user: { id: string }; session?: { id: string; userId: string } | null } | null;
};

/** The selected workspace as the app's workspace context reports it, and whether that selection has settled. */
export type ReadinessWorkspaceSelection = {
  selectedWorkspace?: { id: string; role: string; permissions: readonly Permission[] } | null;
  isSelectionReady: boolean;
};

/** Current authoritative member proof from the canonical workspace capability reader, not the workspace list. */
export type ReadinessMemberAuthority = {
  capability: WorkspaceWriteCapabilities | null;
  isCurrent: (proof: WorkspaceWriteCapabilities | null) => boolean;
};

/** Staged transport seam, NOT the existing workspace-only GET or a new API contract. */
export type ReadinessActorBinding = {
  userId: string;
  sessionId: string;
  memberId: string;
  workspaceId: string;
};

/** An actor-bound response must attest member and workspace independently. The local user and
 * session describe the captured opening, never a server-issued session identifier. The live
 * predicate must be checked before dispatch and after asynchronous response decoding. */
export type ReadinessActorSnapshotReader = {
  client: ApiClient;
  read: (
    expected: ReadinessActorBinding,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean
  ) => Promise<{
    actor: ReadinessActorBinding;
    health: ReceiptHealth;
  }>;
};

export type InboxSetupHostProps = {
  /** Null when the approved server-bound contract is unavailable; no private read or snapshot. */
  reader: ReadinessActorSnapshotReader | null;
  connectionEpoch: number;
  memberAuthority: ReadinessMemberAuthority;
  /** Immediate browser/native connection proof supplied by the actual host. */
  isOnlineNow: (epoch: number) => boolean;
  session: ReadinessSessionState;
  selection: ReadinessWorkspaceSelection;
  /** The API client the app currently uses; replacing it starts a new visit. */
  client: ApiClient;
  /**
   * Whether the device is online right now. The app supplies it from its network source of truth and it
   * has no default: a read starts only while it is true, and going false hides and discards what was read.
   */
  isOnline: boolean;
  /** Called once when the server refuses the read, so the app can refresh the access it holds. */
  onAccessLost?: () => void;
};
