import { useApiClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { CustomerDirectoryScreen } from './customerDirectoryScreen';
import { createCustomerDirectoryReader } from './reader';
import type { CustomerDirectoryScope, CustomerOrderNavigator } from './types';

/** Counts a client change as a new revision, so a swapped API client retires the whole visit. */
function useClientRevision<Client>(client: Client): number {
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  return revision;
}

/**
 * A focus transition synchronously retires the previous generation, even if React batches the
 * blur and refocus into one focused render. A press must belong to the latest committed generation.
 */
function useRouteFocus() {
  const live = useRef({ focused: false, generation: 0 });
  const [committed, setCommitted] = useState({ focused: false, generation: 0 });
  useFocusEffect(
    useCallback(() => {
      const transition = (focused: boolean) => {
        if (live.current.focused === focused) return;
        const next = { focused, generation: live.current.generation + 1 };
        live.current = next;
        setCommitted(next);
      };
      transition(true);
      return () => transition(false);
    }, [])
  );
  const isFocused = useCallback(
    (generation: number | undefined) =>
      live.current.focused && live.current.generation === generation,
    []
  );
  return { ...committed, isFocused };
}

/**
 * Mounts the customer directory for one coherent session, client, workspace and permission set. Nothing may be read
 * while the session is pending, refetching or errored, or the workspace selection is pending, or when the session's user and id disagree or
 * are absent; a missing session is never claimed as signed out here.
 */
export function CustomerDirectoryRoute() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const {
    focused: screenFocused,
    generation: screenFocusGeneration,
    isFocused: isScreenFocused,
  } = useRouteFocus();
  // Opens the existing order detail route, which checks the session, workspace and order permission itself.
  const navigateToOrder = useCallback<CustomerOrderNavigator>(
    (href) => router.push(href),
    [router]
  );
  const client = useApiClient();
  const clientRevision = useClientRevision(client);
  const reader = useMemo(() => createCustomerDirectoryReader(client), [client]);
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const sessionUserId = data?.session?.userId;
  const coherent = Boolean(userId) && Boolean(sessionId) && sessionUserId === userId;
  const ready = !isPending && !isRefetching && !error && isSelectionReady && coherent;
  const refreshAuthorization = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY }),
    [queryClient]
  );
  const scope: CustomerDirectoryScope | null =
    coherent && userId && sessionId && sessionUserId && selectedWorkspace
      ? {
          userId,
          sessionId,
          sessionUserId,
          clientRevision,
          workspaceId: selectedWorkspace.id,
          permissions: selectedWorkspace.permissions,
        }
      : null;
  return (
    <CustomerDirectoryScreen
      scope={scope}
      ready={ready}
      reader={reader}
      onAccessLost={refreshAuthorization}
      navigateToOrder={navigateToOrder}
      screenFocused={screenFocused}
      screenFocusGeneration={screenFocusGeneration}
      isScreenFocused={isScreenFocused}
    />
  );
}
