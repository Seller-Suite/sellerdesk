import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';

import type { SelectionHostBinding } from './types';

const WorkspaceSelectionHostContext = createContext<SelectionHostBinding | null>(null);
// Carried apart from the binding so a refresh of the same session does not change the binding's identity or the sign-in generation.
const WorkspaceSelectionSettledContext = createContext<boolean>(true);

export type WorkspaceSelectionHostProviderProps = PropsWithChildren<{
  sessionId: string | undefined;
  client: object | undefined;
  /** False while the session is loading, refreshing or failed; the list and selection then retire their readiness. Defaults to true. */
  isSettled?: boolean;
}>;

// Tells the workspace selection which session and api client the host is signed in with, so replacing either one for the same user retires the selection.
export function WorkspaceSelectionHostProvider({
  children,
  sessionId,
  client,
  isSettled = true,
}: WorkspaceSelectionHostProviderProps) {
  const binding = useMemo<SelectionHostBinding>(() => ({ sessionId, client }), [sessionId, client]);

  return (
    <WorkspaceSelectionHostContext.Provider value={binding}>
      <WorkspaceSelectionSettledContext.Provider value={isSettled}>
        {children}
      </WorkspaceSelectionSettledContext.Provider>
    </WorkspaceSelectionHostContext.Provider>
  );
}

// Reads the host binding; null when no host supplies one, in which case the selection is bound to the user alone.
export function useWorkspaceSelectionHost(): SelectionHostBinding | null {
  return useContext(WorkspaceSelectionHostContext);
}

// Reads whether the host's session is settled; true when no host supplies one.
export function useWorkspaceSelectionSettled(): boolean {
  return useContext(WorkspaceSelectionSettledContext);
}
