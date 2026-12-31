import type { ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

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

export type InboxSetupHostProps = {
  session: ReadinessSessionState;
  selection: ReadinessWorkspaceSelection;
  /** The API client the app currently uses; replacing it starts a new visit. */
  client: ApiClient;
  /** Called once when the server refuses the read, so the app can refresh the access it holds. */
  onAccessLost?: () => void;
};
