import type { WorkspaceListItem } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { clearQueriesForOtherWorkspaces } from '@/providers/utils';

import type { SelectionState, WorkspaceSelectionStorage } from '../types';
import { buildSelectedWorkspaceStorageKey, resolveSelectedWorkspace } from '../utils';

export type UseWorkspaceSelectionOptions = {
  userId: string | undefined;
  workspaces: readonly WorkspaceListItem[];
  storage: WorkspaceSelectionStorage;
};

// Nothing is loaded yet; the first render of a signed-in user waits for the stored id before it picks a business.
const INITIAL_SELECTION: SelectionState = { userId: undefined, workspaceId: null, isLoaded: false };

// Tracks the selected business for one user: loads the saved id, falls back to the first listed business, saves each change,
// and clears cached data of other businesses whenever the resolved selection changes.
export function useWorkspaceSelection({
  userId,
  workspaces,
  storage,
}: UseWorkspaceSelectionOptions) {
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<SelectionState>(INITIAL_SELECTION);
  // A selection made for another user is ignored, so one person's choice never applies to the next sign-in.
  const isOwnSelection = selection.userId === userId;
  const preferredId = isOwnSelection ? selection.workspaceId : null;
  const selectedWorkspace = resolveSelectedWorkspace(workspaces, preferredId);
  const isSelectionReady = userId === undefined || (isOwnSelection && selection.isLoaded);
  const selectedWorkspaceId = selectedWorkspace?.id;

  // Reads the saved id for this user; a failed read counts as nothing saved.
  useEffect(() => {
    if (userId === undefined) return undefined;
    let isCurrent = true;

    storage
      .read(buildSelectedWorkspaceStorageKey(userId))
      .catch(() => null)
      .then((storedId) => {
        if (!isCurrent) return;
        setSelection((previous) =>
          previous.userId === userId && previous.isLoaded
            ? previous
            : { userId, workspaceId: storedId, isLoaded: true }
        );
      });

    return () => {
      isCurrent = false;
    };
  }, [storage, userId]);

  // Keeps the user that is signed in now, so a late callback from an earlier user can be recognised and ignored.
  const currentUserIdRef = useRef(userId);
  useEffect(() => {
    currentUserIdRef.current = userId;
  }, [userId]);

  // Records the chosen business for this user; the id may not be in the list yet, and resolution falls back until it is.
  // A choice from a user who is no longer current is dropped, so it cannot replace the selection of the user now signed in.
  const selectWorkspace = useCallback(
    (workspaceId: string) => {
      if (userId !== currentUserIdRef.current) return;
      setSelection({ userId, workspaceId, isLoaded: true });
      if (userId !== undefined) {
        void storage
          .write(buildSelectedWorkspaceStorageKey(userId), workspaceId)
          .catch(() => undefined);
      }
    },
    [storage, userId]
  );

  // Once the selection is known, drops cached queries of every other business, on a switch or when a fallback changes the selection.
  useEffect(() => {
    if (!isSelectionReady || selectedWorkspaceId === undefined) return;
    clearQueriesForOtherWorkspaces(queryClient, selectedWorkspaceId);
  }, [isSelectionReady, queryClient, selectedWorkspaceId]);

  return { selectedWorkspace, isSelectionReady, selectWorkspace };
}
