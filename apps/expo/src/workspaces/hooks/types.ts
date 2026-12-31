import type { WorkspaceListItem } from '@repo/contracts';

/**
 * What useWorkspaces hands to its callers (WorkspaceStack and the shell provider). The key stays ['workspaces', userId] and the
 * data stays WorkspaceListItem[], so the create flow's setQueryData and every invalidation by WORKSPACES_QUERY_KEY keep working.
 */
export type WorkspacesResult = {
  /** The list for the current signed-in user, or undefined when it was never loaded, was refused, or the hook is inactive. */
  data: WorkspaceListItem[] | undefined;
  error: Error | null;
  status: 'pending' | 'error' | 'success';
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
  isFetching: boolean;
  /** Reads the list again; a refusal is lifted once that read settles without being refused again. */
  refetch: () => Promise<unknown>;
};
