import { getBusinessSettings, updateBusinessSettings, useApiClient } from '@repo/api-client';
import type { BusinessSettings, UpdateBusinessSettingsRequest } from '@repo/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { BUSINESS_SETTINGS_QUERY_KEY } from './constants';

/** Thrown when an answer arrives for a view or authorization that is no longer current; it is never shown. */
class RetiredViewError extends Error {
  constructor() {
    super('The business settings request belongs to a retired view.');
  }
}

/**
 * Reads the business settings into one private query owned by this mounted view. The key carries the
 * authorization scope (user, session, transport, workspace, permissions) and a per-mount id, the
 * cache entry is removed on teardown, and a real refusal retires the whole authorization visit.
 */
export function useBusinessSettings(
  scope: string,
  workspaceId: string,
  visit: PrivateReadVisit,
  isAuthorized: () => boolean
) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const key = [BUSINESS_SETTINGS_QUERY_KEY, scope, mount];
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cache.removeQueries({ queryKey: [BUSINESS_SETTINGS_QUERY_KEY, scope, mount], exact: true });
    };
  }, [cache, scope, mount]);
  /** Reports whether this mounted view, its visit and the current authentication still match. */
  function isLive() {
    return active.current && visit.isCurrent() && isAuthorized();
  }
  const query = useQuery({
    queryKey: key,
    enabled: !visit.refused,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      // The view, the visit and the authenticated scope must all still be live before the request leaves and before its answer is kept.
      if (!isLive()) throw new RetiredViewError();
      try {
        const settings = await getBusinessSettings(client, workspaceId, { signal });
        if (!isLive()) throw new RetiredViewError();
        return settings;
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

/**
 * Saves a settings change once (never retried automatically). A refusal retires the visit. The
 * answer is handed only to the form that sent it and is never written into the query cache, so a
 * late success cannot publish private data into a retired cache; the workspace list is refreshed
 * because the write did happen. The mutation keeps no result after it settles.
 */
export function useUpdateBusinessSettings(workspaceId: string, visit: PrivateReadVisit) {
  const client = useApiClient();
  const cache = useQueryClient();
  return useMutation<BusinessSettings, Error, UpdateBusinessSettingsRequest>({
    retry: false,
    gcTime: 0,
    mutationFn: async (request) => {
      try {
        return await updateBusinessSettings(client, workspaceId, request);
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
    },
  });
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
