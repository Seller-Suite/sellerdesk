import type { WorkspaceListItem } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { clearQueriesForOtherWorkspaces } from '@/providers/utils';

import { NO_WORKSPACES } from '../constants';

import type { SelectionHostBinding, SelectionState, WorkspaceSelectionStorage } from '../types';
import {
  buildSelectedWorkspaceStorageKey,
  isSelectionForSignIn,
  normalizeWorkspaceId,
  resolveSelectedWorkspace,
  serializeSelectionStorage,
} from '../utils';
import { useWorkspaceSelectionHost, useWorkspaceSelectionSettled } from '../workspaceSelectionHost';

export type UseWorkspaceSelectionOptions = {
  userId: string | undefined;
  workspaces: readonly WorkspaceListItem[];
  storage: WorkspaceSelectionStorage;
};

// The generation that no callback holds, set while the hook is unmounted so every kept callback is refused.
const RETIRED_GENERATION = -1;

// A fresh selection for one sign-in: nothing is loaded yet, so the first render of a signed-in user waits for the stored id.
function createSelectionState(
  userId: string | undefined,
  host: SelectionHostBinding | null,
  generation: number
): SelectionState {
  return {
    userId,
    sessionId: host?.sessionId,
    client: host?.client,
    generation,
    workspaceId: null,
    isLoaded: false,
  };
}

// Tracks the selected business for one sign-in (user, session and api client): loads the saved id, shows only a business this user
// is an active member of, saves each choice in order, and clears cached data of other businesses whenever the resolved selection changes.
export function useWorkspaceSelection({
  userId,
  workspaces,
  storage,
}: UseWorkspaceSelectionOptions) {
  const queryClient = useQueryClient();
  const host = useWorkspaceSelectionHost();
  const isSessionSettled = useWorkspaceSelectionSettled();
  const [selection, setSelection] = useState<SelectionState>(() =>
    createSelectionState(userId, host, 0)
  );
  // A new sign-in starts a new generation with nothing loaded: another user, a replaced session or client of the same user,
  // or the same user coming back (A, then B, then A again).
  if (!isSelectionForSignIn(selection, userId, host)) {
    setSelection(createSelectionState(userId, host, selection.generation + 1));
  }
  const { generation } = selection;
  const isOwnSelection = isSelectionForSignIn(selection, userId, host);
  // With a host binding, a signed-in user must come with a coherent session; without one the selection stays closed.
  const isBound = userId === undefined || host === null || host.sessionId !== undefined;
  const preferredId = isOwnSelection ? selection.workspaceId : null;
  // A session that is loading, refreshing or failed retires readiness too, without changing which sign-in the selection belongs to.
  const isSelectionReady =
    userId === undefined || (isBound && isSessionSettled && isOwnSelection && selection.isLoaded);
  // Fails closed: no business is exposed while the saved id is unread, the session is not coherent, or nobody is signed in.
  const selectedWorkspace =
    userId !== undefined && isSelectionReady
      ? resolveSelectedWorkspace(workspaces, preferredId)
      : undefined;
  const selectedWorkspaceId = selectedWorkspace?.id;

  // Keeps the generation that is committed now, and retires it when the sign-in changes or the hook unmounts,
  // so a callback kept from an earlier sign-in, or from a screen that is gone, is recognised and ignored.
  const currentGenerationRef = useRef(generation);
  useLayoutEffect(() => {
    currentGenerationRef.current = generation;
    return () => {
      currentGenerationRef.current = RETIRED_GENERATION;
    };
  }, [generation]);

  // Reads the saved id for this sign-in; a failed or corrupt read counts as nothing saved, and a late read never overrides a newer choice.
  useEffect(() => {
    if (userId === undefined || !isBound) return undefined;
    let isCurrent = true;

    serializeSelectionStorage(storage)
      .read(buildSelectedWorkspaceStorageKey(userId))
      .catch(() => null)
      .then((storedId) => {
        if (!isCurrent) return;
        setSelection((previous) =>
          previous.generation === generation && !previous.isLoaded
            ? { ...previous, workspaceId: normalizeWorkspaceId(storedId), isLoaded: true }
            : previous
        );
      });

    return () => {
      isCurrent = false;
    };
  }, [generation, isBound, storage, userId]);

  // Records the chosen business for this sign-in; the id may not be in the list yet (a business just created), and resolution
  // shows it only once the list has it. A choice from an earlier sign-in, an unmounted screen, an incoherent session or with
  // nobody signed in is refused. Saves are queued per user key, so the last choice is the one that stays saved, and a queued
  // save checks the generation again when its turn comes, so a sign-in that ended while it waited never reaches storage.
  const selectWorkspace = useCallback(
    (workspaceId: string) => {
      const chosenId = normalizeWorkspaceId(workspaceId);
      if (userId === undefined || chosenId === null || !isBound || !isSessionSettled) return;
      const isCurrentGeneration = () => currentGenerationRef.current === generation;
      if (!isCurrentGeneration()) return;
      setSelection((previous) =>
        previous.generation === generation
          ? { ...previous, workspaceId: chosenId, isLoaded: true }
          : previous
      );
      void serializeSelectionStorage(storage)
        .writeIfCurrent(buildSelectedWorkspaceStorageKey(userId), chosenId, isCurrentGeneration)
        .catch(() => undefined);
    },
    [generation, isBound, isSessionSettled, storage, userId]
  );

  // The saved business id that was last seen in the list, so a later disappearance can be told apart from a business not listed yet.
  const lastListedChoiceRef = useRef<{ generation: number; workspaceId: string } | null>(null);
  // A business this user was a member of and no longer is (membership revoked in an available list) stops being preferred, so it is never shown again by itself.
  useEffect(() => {
    // An unavailable list (loading, refused, inactive) says nothing about membership, so only a real list can retire a business.
    if (workspaces === NO_WORKSPACES) return;
    if (!isSelectionReady || userId === undefined || preferredId === null) return;
    if (workspaces.some(({ id }) => id === preferredId)) {
      lastListedChoiceRef.current = { generation, workspaceId: preferredId };
      return;
    }
    const lastListed = lastListedChoiceRef.current;
    if (lastListed?.generation !== generation || lastListed.workspaceId !== preferredId) return;
    setSelection((previous) =>
      previous.generation === generation && previous.workspaceId === preferredId
        ? { ...previous, workspaceId: null }
        : previous
    );
  }, [generation, isSelectionReady, preferredId, userId, workspaces]);

  // Once the selection is known, drops cached queries of every other business, on a switch or when a fallback changes the selection.
  // With no business left to select (all memberships gone), every business's cached queries go.
  useEffect(() => {
    if (!isSelectionReady || userId === undefined) return;
    clearQueriesForOtherWorkspaces(queryClient, selectedWorkspaceId);
  }, [isSelectionReady, queryClient, selectedWorkspaceId, userId]);

  return { selectedWorkspace, isSelectionReady, selectWorkspace };
}
