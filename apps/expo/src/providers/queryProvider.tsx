import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { Button, Screen, Text } from '@repo/ui';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
  type ReactNode,
} from 'react';
import { AppState, Platform } from 'react-native';

import { QUERY_STALE_TIME_MS } from './constants';
import { useConnectivityGate } from './connectivity';
import type { ConnectivityPort, NativeConnectionProof } from './types';
import { shouldRetryQuery } from './utils';

// Builds the one query client for an app session: bounded query retries; mutations never retry and never wait for the network,
// so native mutations never pause and replay on reconnect. This is not an authorization or transport guarantee;
// guarded actions must still validate live online proof immediately before dispatch. Web keeps its existing defaults.
export function createQueryClient(withConnectivity = false) {
  return new QueryClient({
    defaultOptions: {
      mutations:
        withConnectivity && Platform.OS !== 'web'
          ? { networkMode: 'always', retry: false }
          : { retry: false },
      queries: { retry: shouldRetryQuery, staleTime: QUERY_STALE_TIME_MS },
    },
  });
}

// Tells TanStack Query when the native app is foregrounded so stale data refetches; web uses the page visibility default.
function useNativeFocusRefetch() {
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;

    const subscription = AppState.addEventListener('change', (state) => {
      focusManager.setFocused(state === 'active');
    });

    return () => subscription.remove();
  }, []);
}

// Empties the cache when a signed-in user signs out or is replaced by another user; a first sign-in keeps the fetches already under way.
function useClearCacheOnUserChange(userId: string | undefined) {
  const queryClient = useQueryClient();
  const previousUserId = useRef(userId);

  useEffect(() => {
    if (previousUserId.current !== undefined && previousUserId.current !== userId) {
      queryClient.clear();
    }
    previousUserId.current = userId;
  }, [queryClient, userId]);
}

// Wires focus handling and per-user cache clearing to the client; renders nothing.
function QueryEnvironment({ userId }: { userId: string | undefined }) {
  useNativeFocusRefetch();
  useClearCacheOnUserChange(userId);
  return null;
}

// Shown instead of the app while the native startup connectivity check has not confirmed a connection.
function ConnectivityWaitScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <Screen>
      <Text accessibilityRole="alert">
        Waiting for a connection. SellerSet opens once you are online.
      </Text>
      <Button label="Try again" onPress={onRetry} />
    </Screen>
  );
}

const NativeConnectionProofContext = createContext<NativeConnectionProof | null>(null);

/** No port or web default is ever interpreted as a native positive proof. Consumers must subscribe. */
export function useNativeConnectionProof(): NativeConnectionProof | null {
  return useContext(NativeConnectionProofContext);
}

type QueryProviderProps = PropsWithChildren<{
  userId?: string;
  // Native network source, fixed for the entire provider mount (remount to change it). Unknown, offline or a failed
  // read keep the app closed until the first proof. Ignored on web, which keeps the browser's own online and offline events.
  connectivity?: ConnectivityPort;
  // Replaces the default waiting screen while startup is blocked.
  connectivityFallback?: ReactNode;
}>;

// Provides the session's query client and the policies that keep it correct across focus, connectivity and sign-out.
export function QueryProvider({
  children,
  userId,
  connectivity,
  connectivityFallback,
}: QueryProviderProps) {
  const source = Platform.OS === 'web' ? undefined : connectivity;
  const [binding] = useState(() => ({
    source,
    queryClient: createQueryClient(!!source),
  }));
  // A QueryClient's mutation policy is fixed for its lifetime: a late native source
  // must never turn its old online-only mutation queue into a reconnect replay. The
  // caller must remount the provider with a new client instead of changing the source.
  const gate = useConnectivityGate(binding.source);
  if (source !== binding.source) {
    throw new Error('QueryProvider connectivity cannot change during a mount.');
  }
  const { queryClient } = binding;

  return (
    <QueryClientProvider client={queryClient}>
      <QueryEnvironment userId={userId} />
      <NativeConnectionProofContext.Provider value={gate.proof}>
        {gate.isOpen
          ? children
          : (connectivityFallback ?? <ConnectivityWaitScreen onRetry={gate.retry} />)}
      </NativeConnectionProofContext.Provider>
    </QueryClientProvider>
  );
}
