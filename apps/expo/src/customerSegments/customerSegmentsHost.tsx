import {
  createCustomerSegmentClient,
  useApiClient,
  type CustomerSegmentClient,
} from '@repo/api-client';
import { onlineManager } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { Button } from '@repo/ui';

import { resolveApiUrl } from '@/lib/apiUrl';
import { authClient } from '@/lib/authClient';
import { recheckSession } from '@/lib/sessionRecheck';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { createSegmentConnectivity, type SegmentOnlineProof } from './access';
import { CustomerSegmentsRoute } from './customerSegmentsRoute';
import { canReadCustomerSegments } from './utils';

// Stable per actual root transport, so concurrent route openings share the same refusal identity.
const transports = new WeakMap<object, CustomerSegmentClient>();

/** Returns one feature transport using exactly the root API's authorized session transport and configured API origin. */
function transportFor(api: object) {
  let client = transports.get(api);
  if (!client) {
    client = createCustomerSegmentClient(resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__), {
      auth: {
        usesBrowserCookies: Platform.OS === 'web',
        getCookie: () => authClient.getCookie(),
        onUnauthorized: recheckSession,
      },
    });
    transports.set(api, client);
  }
  return client;
}

/** A positive browser connectivity observation only; native stays unavailable until its separately reviewed proof is supplied. */
export function createWebSegmentOnlineProof(): SegmentOnlineProof | undefined {
  if (Platform.OS !== 'web') return undefined;
  return {
    read: () =>
      typeof navigator !== 'undefined' && navigator.onLine === true && onlineManager.isOnline(),
    subscribe(listener) {
      if (typeof window === 'undefined') return () => undefined;
      window.addEventListener('online', listener);
      window.addEventListener('offline', listener);
      const unsubscribe = onlineManager.subscribe(listener);
      return () => {
        window.removeEventListener('online', listener);
        window.removeEventListener('offline', listener);
        unsubscribe();
      };
    },
  };
}

/** Staged only: the central route owner must explicitly mount this after the API router and approved host proof are available. */
export function CustomerSegmentsHost({
  onlineProof,
  onBack,
}: {
  onlineProof?: SegmentOnlineProof;
  onBack?: () => void;
}) {
  const api = useApiClient();
  const transport = useMemo(() => transportFor(api), [api]);
  const webProof = useMemo(() => createWebSegmentOnlineProof(), []);
  const active = useRef<object | undefined>(undefined);
  const token = { onBack, api };
  useLayoutEffect(() => {
    active.current = token;
    return () => {
      active.current = undefined;
    };
  });
  return (
    <View className="min-h-0 flex-1">
      {onBack ? (
        <View className="items-start px-4 pt-3">
          <Button
            label="Back to customers"
            variant="secondary"
            onPress={() => {
              if (active.current === token) token.onBack?.();
            }}
          />
        </View>
      ) : null}
      <CustomerSegmentsRoute client={transport} onlineProof={onlineProof ?? webProof} />
    </View>
  );
}

/** Staged customer-directory navigation action. No network read or private data before the target host proves the member. */
export function CustomerSegmentsEntryAction({
  onOpen,
  onlineProof,
}: {
  onOpen: () => void;
  onlineProof?: SegmentOnlineProof;
}) {
  const api = useApiClient();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const webProof = useMemo(() => createWebSegmentOnlineProof(), []);
  const proof = onlineProof ?? webProof;
  const connectivity = useMemo(() => createSegmentConnectivity(proof), [proof]);
  const online = useSyncExternalStore(
    connectivity.subscribe,
    connectivity.read,
    connectivity.serverSnapshot
  );
  const userId = data?.user.id;
  const sessionId = data?.session.id;
  const ready = Boolean(
    userId?.trim() &&
    sessionId?.trim() &&
    data?.session.userId === userId &&
    !isPending &&
    !isRefetching &&
    !error &&
    isSelectionReady &&
    selectedWorkspace &&
    canReadCustomerSegments(selectedWorkspace.permissions) &&
    online.ready
  );
  const committed = useRef<object | undefined>(undefined);
  // Every committed render receives a distinct action token; A->B->A cannot revive an older navigation callback.
  const registration = { api, ready, selectedWorkspace, userId, sessionId, onOpen, proof };
  useLayoutEffect(() => {
    committed.current = registration;
    return () => {
      committed.current = undefined;
    };
  });
  if (!ready) return null;
  return (
    <Button
      label="Customer segments"
      variant="secondary"
      onPress={() => {
        if (
          committed.current !== registration ||
          !registration.ready ||
          !connectivity.isCurrent(online)
        )
          return;
        registration.onOpen();
      }}
    />
  );
}
