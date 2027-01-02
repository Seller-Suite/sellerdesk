import { getBusinessSettings, updateBusinessSettings, useApiClient } from '@repo/api-client';
import type { BusinessSettings, UpdateBusinessSettingsRequest } from '@repo/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { InboxActionOpening } from '@/inbox/received/actionOpening';
import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { BUSINESS_SETTINGS_QUERY_KEY } from './constants';
import {
  invokeStagedBusinessSettings,
  type StagedBusinessSettingsBinding,
} from './stagedBusinessSettingsWriter';

/** Thrown when an answer arrives for a view or authorization that is no longer current; it is never shown. */
class RetiredViewError extends Error {
  constructor() {
    super('The business settings request belongs to a retired view.');
  }
}

/**
 * Reads the business settings into one private query owned by this mounted view. The key carries the
 * opaque per-opening mount id (never user/session/workspace metadata), and the
 * cache entry is removed on teardown, and a real refusal retires the whole authorization visit.
 */
export function useBusinessSettings(
  workspaceId: string,
  visit: PrivateReadVisit,
  isAuthorized: () => boolean,
  bindMember: (memberId: string) => boolean,
  opening: InboxActionOpening,
  viewOpening: InboxActionOpening,
  readReady: boolean
) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const key = [BUSINESS_SETTINGS_QUERY_KEY, mount];
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cache.removeQueries({ queryKey: [BUSINESS_SETTINGS_QUERY_KEY, mount], exact: true });
    };
  }, [cache, mount]);
  /** Reports whether this mounted view, its visit and the current authentication still match. */
  function isLive() {
    return active.current && visit.isCurrent() && isAuthorized() && viewOpening.isCurrent();
  }
  const query = useQuery({
    queryKey: key,
    enabled: !visit.refused && readReady,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      // The view, the visit and the authenticated scope must all still be live before the request leaves and before its answer is kept.
      if (!isLive() || !opening.isCurrent()) throw new RetiredViewError();
      try {
        const receipt = await getBusinessSettings(client, workspaceId, {
          signal,
          includeActor: true,
          isCurrent: () => isLive() && opening.isCurrent(),
        });
        if (!isLive() || !opening.isCurrent()) throw new RetiredViewError();
        // A same-user membership replacement cannot inherit a former member's private view or unknown write.
        if (!bindMember(receipt.actorMemberId)) {
          active.current = false;
          visit.refuse();
          throw new RetiredViewError();
        }
        return receipt;
      } catch (error) {
        // A refusal retires this visit even if the view that asked has already been replaced.
        if (isPrivateReadRefusal(error)) {
          active.current = false;
          visit.refuse();
        }
        throw error;
      }
    },
  });
  return { query, isActive: isLive };
}

/** Thrown instead of sending when the form, visit, session or draft that asked to save is no longer current; nothing was sent, so it is never an unknown outcome. */
export class StaleSaveError extends Error {
  constructor() {
    super('The business settings save belongs to a retired form or authorization.');
  }
}

/** A save request plus the proof, checked at the moment of sending, that its form, visit, session and draft are still the current ones. */
export type SaveBusinessSettingsCommand = {
  request: UpdateBusinessSettingsRequest;
  canDispatch: () => boolean;
  staged?: { binding: StagedBusinessSettingsBinding; base: BusinessSettings };
};

/**
 * Saves a settings change once (never retried automatically). The mutation never waits for the
 * network to come back (`networkMode: 'always'`), so nothing is queued and replayed later under a
 * different session; and right before the request leaves, the command's proof and the API client
 * must still be the current ones, otherwise nothing is sent. A refusal retires the visit. The
 * answer is handed only to the form that sent it and is never written into the query cache, so a
 * late success cannot publish private data into a retired cache; the workspace list is refreshed
 * because the write did happen. The mutation keeps no result after it settles.
 */
export function useUpdateBusinessSettings(workspaceId: string, visit: PrivateReadVisit) {
  const client = useApiClient();
  const cache = useQueryClient();
  const currentClient = useRef(client);
  useLayoutEffect(() => {
    currentClient.current = client;
  });
  const mutation = useMutation<
    BusinessSettings,
    Error,
    SaveBusinessSettingsCommand & { sentWith: typeof client }
  >({
    retry: false,
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async ({ request, canDispatch, sentWith, staged }) => {
      // The client the save was asked with must still be the current one. No await sits between these checks and the request, so nothing can retire the form in between.
      if (currentClient.current !== sentWith || visit.refused || !canDispatch()) {
        throw new StaleSaveError();
      }
      try {
        return staged
          ? await invokeStagedBusinessSettings(
              staged.binding,
              workspaceId,
              staged.base,
              request,
              canDispatch
            )
          : await updateBusinessSettings(sentWith, workspaceId, request);
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    onSuccess: (_data, command) => {
      if (!command.staged) void cache.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
    },
  });
  /** Starts a save bound to the API client of this render. */
  function save(command: SaveBusinessSettingsCommand) {
    return mutation.mutateAsync({ ...command, sentWith: client });
  }
  return { isPending: mutation.isPending, save };
}

/**
 * What the visit knows about saving, shared by every form shown during it: whether a save is in
 * flight and whether a save's outcome is unknown. It outlives any one form, so remounting the form
 * inside the same visit cannot unlock a write that may still land or may already have landed.
 */
export type SaveGate = {
  inFlight: boolean;
  unknown: boolean;
  /** Changes the gate and tells subscribed forms, synchronously. */
  set: (patch: { inFlight?: boolean; unknown?: boolean }) => void;
  subscribe: (listener: () => void) => () => void;
  /** A counter that moves on every change, for `useSyncExternalStore`. */
  getVersion: () => number;
};

/** Creates an open gate: nothing in flight, no unknown outcome. */
export function createSaveGate(): SaveGate {
  const listeners = new Set<() => void>();
  let version = 0;
  const gate: SaveGate = {
    inFlight: false,
    unknown: false,
    set(patch) {
      Object.assign(gate, patch);
      version += 1;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
  };
  return gate;
}

/** One save gate for the lifetime of the calling component (the authorization visit). */
export function useSaveGate() {
  return useState(createSaveGate)[0];
}

/** Asks the browser to confirm before the tab closes or reloads while edits are unsaved; native has no such event, so it does nothing there. */
export function useUnsavedChangesGuard(isDirty: boolean) {
  useEffect(() => {
    if (Platform.OS !== 'web' || !isDirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);
}
