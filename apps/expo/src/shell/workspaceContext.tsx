import type { WorkspaceListItem } from '@repo/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';

import { useWorkspaceSelection } from './hooks/useWorkspaceSelection';
import { createWorkspaceSelectionProof } from './selectionProof';
import { useWorkspaceSelectionHost, useWorkspaceSelectionSettled } from './workspaceSelectionHost';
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
  const {
    selectedWorkspace,
    isSelectionReady,
    selectWorkspace: chooseWorkspace,
  } = useWorkspaceSelection({
    userId,
    workspaces,
    storage,
  });

  const host = useWorkspaceSelectionHost();
  const hostSettled = useWorkspaceSelectionSettled();
  const hostSessionId = host?.sessionId;
  const hostClient = host?.client;
  const [controller] = useState(createWorkspaceSelectionProof);
  const [revision, advanceRevision] = useReducer((value: number) => value + 1, 0);
  const currentChoice = useRef<typeof chooseWorkspace | null>(null);
  const workspaceId = selectedWorkspace?.id;
  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  useLayoutEffect(() => {
    currentChoice.current = chooseWorkspace;
    return () => {
      if (currentChoice.current === chooseWorkspace) currentChoice.current = null;
    };
  }, [chooseWorkspace]);
  useLayoutEffect(() => {
    if (
      userId &&
      isSelectionReady &&
      workspaceId &&
      permissionFingerprint !== undefined &&
      hostSettled
    ) {
      const authority =
        host &&
        userId.trim() &&
        hostSessionId?.trim() &&
        hostClient &&
        (typeof hostClient === 'object' || typeof hostClient === 'function')
          ? { userId, sessionId: hostSessionId, client: hostClient }
          : null;
      controller.commit(workspaceId, permissionFingerprint, authority);
    } else controller.retire();
    return controller.retire;
  }, [
    controller,
    chooseWorkspace,
    host,
    hostClient,
    hostSessionId,
    hostSettled,
    isSelectionReady,
    permissionFingerprint,
    revision,
    userId,
    workspaceId,
  ]);

  const selectWorkspace = useCallback(
    (id: string) => {
      if (currentChoice.current !== chooseWorkspace) return;
      // The underlying W30 controller still owns validation, sign-in generation, persistence and
      // fallback. Retire proof *before* invoking it, including same-tick A→B→A or a no-op choice.
      controller.retire();
      chooseWorkspace(id);
      advanceRevision();
    },
    [chooseWorkspace, controller]
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      selectedWorkspace,
      isSelectionReady,
      selectWorkspace,
      selectionProof: controller.proof,
    }),
    [controller, workspaces, selectedWorkspace, isSelectionReady, selectWorkspace]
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
