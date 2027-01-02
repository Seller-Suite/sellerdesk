import { useApiClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CustomerDirectoryFeaturesHost } from './customerDirectoryFeaturesHost';
import { CustomerDirectoryScreen } from './customerDirectoryScreen';
import { createCustomerNativeFeatureConnection } from './nativeFeatureConnection';
import { createCustomerDirectoryReader } from './reader';
import { useCustomerErasureVisitProof } from './erasureVisitProof';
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

/** Read-only feature mount is enabled only with the paired actual API/CORS integration. */
export const CUSTOMER_DIRECTORY_FEATURES_READ_ENABLED: boolean = true;

const unavailable = () => null;
const noSubscription = () => () => undefined;

type RouteProps = {
  featuresEnabled?: boolean;
  featureConnection?: CapabilityConnectionProof;
};

/** Mounts the existing directory and its paired read-only feature host for a coherent session. */
export function CustomerDirectoryRoute({
  featuresEnabled = CUSTOMER_DIRECTORY_FEATURES_READ_ENABLED,
  featureConnection,
}: RouteProps = {}) {
  const queryClient = useQueryClient();
  const native = useNativeConnectionProof();
  const nativeConnection = useMemo(
    () => (Platform.OS !== 'web' && native ? createCustomerNativeFeatureConnection(native) : null),
    [native]
  );
  const nativeGeneration = useSyncExternalStore(
    nativeConnection?.subscribe ?? noSubscription,
    nativeConnection?.getSnapshot ?? unavailable,
    unavailable
  );
  // Preserve the existing native directory and its baseline tag projection when proof is absent.
  // Only a positive read connection supplies the exact richer feature host; no write gate changes.
  const readConnection =
    featureConnection ?? (nativeGeneration !== null ? (nativeConnection ?? undefined) : undefined);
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
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const isErasureVisitCurrent = useCustomerErasureVisitProof(client, selectionProof);
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const root = useRootSessionDispatch();
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const sessionUserId = data?.session?.userId;
  const coherent = Boolean(userId) && Boolean(sessionId) && sessionUserId === userId;
  const rootAuthority = root?.proof?.authority;
  const observedEpoch =
    featuresEnabled &&
    rootAuthority?.kind === 'signed-in' &&
    rootAuthority.userId === userId &&
    rootAuthority.sessionId === sessionId
      ? root?.proof?.identityEpoch
      : undefined;
  // Keep the same-auth refusal owner over a readiness gap, but never across root identity ABA.
  const [lastRoot, setLastRoot] = useState<{
    userId: string;
    sessionId: string;
    epoch: number;
  } | null>(null);
  if (
    observedEpoch !== undefined &&
    userId &&
    sessionId &&
    (!lastRoot ||
      lastRoot.userId !== userId ||
      lastRoot.sessionId !== sessionId ||
      lastRoot.epoch !== observedEpoch)
  )
    setLastRoot({ userId, sessionId, epoch: observedEpoch });
  const rootIdentityEpoch =
    observedEpoch ??
    (lastRoot && lastRoot.userId === userId && lastRoot.sessionId === sessionId
      ? lastRoot.epoch
      : undefined);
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
          ...(featuresEnabled && rootIdentityEpoch !== undefined ? { rootIdentityEpoch } : {}),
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
      FeatureHost={featuresEnabled ? CustomerDirectoryFeaturesHost : undefined}
      featureConnection={readConnection}
      isErasureVisitCurrent={isErasureVisitCurrent}
    />
  );
}
