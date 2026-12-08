import type { WorkspaceListItem } from '@repo/contracts';
import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';

import { useWorkspaceSelection } from './hooks/useWorkspaceSelection';
import type { WorkspaceContextValue, WorkspaceSelectionStorage } from './types';

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export type WorkspaceProviderProps = PropsWithChildren<{
  userId: string | undefined;
  workspaces: readonly WorkspaceListItem[];
  storage: WorkspaceSelectionStorage;
}>;

// Shares the selected business with the shell and the screens inside it; the list comes from the caller's single workspaces query.
export function WorkspaceProvider({
  children,
  userId,
  workspaces,
  storage,
}: WorkspaceProviderProps) {
  const { selectedWorkspace, isSelectionReady, selectWorkspace } = useWorkspaceSelection({
    userId,
    workspaces,
    storage,
  });

  const value = useMemo<WorkspaceContextValue>(
    () => ({ workspaces, selectedWorkspace, isSelectionReady, selectWorkspace }),
    [workspaces, selectedWorkspace, isSelectionReady, selectWorkspace]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

// Reads the workspace context; throws when called outside WorkspaceProvider, which would mean the shell was mounted without its data.
export function useWorkspaceContext(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (value === null) {
    throw new Error('useWorkspaceContext must be used inside WorkspaceProvider.');
  }
  return value;
}
