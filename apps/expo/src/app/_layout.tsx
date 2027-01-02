import '@/global.css';
import '@/theme/webThemeOverrides';

import { Wordmark } from '@repo/auth';
import { Button, LoadingScreen, Screen, Text, ThemeModeProvider, useThemeMode } from '@repo/ui';
import { Platform, View } from 'react-native';

import { Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import {
  ApiClientProvider,
  createActorBoundReceiptHealthClient,
  createApiClient,
} from '@repo/api-client';
import { useFonts } from 'expo-font';
import { useQueryClient } from '@tanstack/react-query';
import { ThemeProvider, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { AuthShell } from '@/auth/authShell';
import { ReceiptHealthClientProvider } from '@/channelConnection/receiptHealthClientContext';
import {
  asRootSessionAtom,
  createRootSessionAuthority,
  createRootProofCommitGate,
  sameSessionAuthority,
  readRootSessionProof,
  type RootSessionProof,
} from '@/auth/rootSessionAuthority';
import type { RouteAccess } from '@/auth/types';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { captureRegisteredSessionRecheck, registerSessionRefetch } from '@/lib/sessionRecheck';
import { reportError } from '@/observability/errorReporter';
import { resolveApiUrl } from '@/lib/apiUrl';
import { createNetInfoConnectivityPort } from '@/providers/netInfoConnectivity';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';
import { getNavigationTheme } from '@/theme/navigationTheme';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { themeModeStorage } from '@/theme/themeModeStorage';
import { WorkspaceStack } from '@/workspaces/workspaceStack';

// The workspace group is the landing route once an authenticated session has a workspace.
export const unstable_settings = { anchor: '(workspace)' };

// Keep the native splash visible until the initial route or retry screen is ready.
if (Platform.OS !== 'web') void SplashScreen.preventAutoHideAsync();

// Reveals the error screen when startup fails before the initial session check finishes.
export function ErrorBoundary(props: ErrorBoundaryProps) {
  useEffect(() => {
    if (Platform.OS !== 'web') void SplashScreen.hideAsync();
  }, []);

  return <RootErrorScreen {...props} />;
}

// Status bar icons follow the mode on screen, including a mode chosen with the in-app toggle.
function ThemedStatusBar() {
  const { mode } = useThemeMode();

  return <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />;
}

// Root layout: provides the light/dark mode to every screen, then renders the app content.
export default function RootLayout() {
  return (
    <ThemeModeProvider storage={themeModeStorage}>
      <RootLayoutContent />
    </ThemeModeProvider>
  );
}

// Loads fonts, checks the session and gates the route groups; a session that gains workspace access lands on the inbox.
function RootLayoutContent() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  // A font failure still counts as ready so the app renders with system fallbacks.
  const areFontsReady = fontsLoaded || fontError !== null;
  const session = authClient.useSession();
  const [authorityStore] = useState(() =>
    createRootSessionAuthority(asRootSessionAtom(authClient.$store?.atoms?.session))
  );
  const liveProof = useSyncExternalStore(
    authorityStore.subscribe,
    authorityStore.getSnapshot,
    authorityStore.getServerSnapshot
  );
  const { authority: hookAuthority, access: hookAccess } = readRootSessionProof(session);
  // The rendered hook and the direct SDK store must agree. A cached user or a stale hook render
  // never grants a private route (including the admin route).
  const proof =
    hookAccess &&
    liveProof.access &&
    sameSessionAuthority(hookAuthority, liveProof.authority) &&
    hookAccess.canUseWorkspace === liveProof.access.canUseWorkspace &&
    hookAccess.canUseAuth === liveProof.access.canUseAuth &&
    hookAccess.canUseAdmin === liveProof.access.canUseAdmin
      ? liveProof
      : undefined;
  const [lastSettled, setLastSettled] = useState<RootSessionProof | undefined>();
  if (proof && proof !== lastSettled) setLastSettled(proof);
  const confirmed = proof ?? lastSettled;
  const isStarting =
    !areFontsReady || (!confirmed && !session.error && (session.isPending || session.isRefetching));
  const retry = () => {
    // A retained retry button cannot refresh a successor's session.
    if (authorityStore.getSnapshot() === liveProof) void session.refetch();
  };

  useEffect(() => {
    if (Platform.OS !== 'web' && !isStarting) void SplashScreen.hideAsync();
  }, [isStarting]);
  useEffect(() => {
    if (fontError) reportError(fontError, { source: 'fonts' });
  }, [fontError]);

  if (isStarting && Platform.OS === 'web') {
    return (
      <AuthShell loading>
        <LoadingScreen />
      </AuthShell>
    );
  }
  if (isStarting) {
    return (
      <View
        accessible
        accessibilityLabel="Opening SellerSet"
        accessibilityRole="progressbar"
        className="flex-1 items-center justify-center bg-background"
      >
        <Wordmark />
      </View>
    );
  }

  const pending = session.isPending || session.isRefetching;
  const cover = pending ? (
    <LoadingScreen />
  ) : (
    <Screen>
      <Text accessibilityRole="alert">Could not check your session.</Text>
      <Button label="Retry" onPress={retry} />
    </Screen>
  );
  if (!confirmed || !confirmed.access) return cover;

  // Keep one provider/client for the last confirmed sign-in. An unsettled snapshot is NOT a
  // logout: private content is hidden and transport retired, but uncertain writes and selection
  // state are not mistaken for a new account. A genuinely replaced identity gets new providers.
  return (
    <RootSessionRoutes
      key={confirmed.identityEpoch}
      confirmed={confirmed}
      proof={proof}
      access={confirmed.access}
      store={authorityStore}
      refetch={session.refetch}
      cover={cover}
    />
  );
}

/** Clear only the query cache owned by a truly retired provider, never a replacement account's cache. */
function RetireSessionCache() {
  const queryClient = useQueryClient();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      // Strict-mode effect replay is not an account replacement.
      queueMicrotask(() => {
        if (active.current) return;
        void queryClient.cancelQueries();
        queryClient.clear();
      });
    };
  }, [queryClient]);
  return null;
}

/** One provider lifetime for an actual settled account/session, with independently retired read stretches. */
function RootSessionRoutes({
  confirmed,
  proof,
  access,
  store,
  refetch,
  cover,
}: {
  confirmed: RootSessionProof;
  proof: RootSessionProof | undefined;
  access: RouteAccess;
  store: ReturnType<typeof createRootSessionAuthority>;
  refetch: () => Promise<unknown> | unknown;
  cover: ReactNode;
}) {
  const { mode } = useThemeMode();
  const signedIn = confirmed.authority.kind === 'signed-in' ? confirmed.authority : undefined;
  const [commitGate] = useState(() => createRootProofCommitGate(proof));
  const committed = useSyncExternalStore(
    commitGate.subscribe,
    commitGate.getSnapshot,
    commitGate.getServerSnapshot
  );
  const activeProof = proof === committed ? proof : undefined;
  // Make selection/read hosts observe a retired commit before a fresh proof, including an A→gap→A
  // that React batched into one settled render. Do not remount this same-auth provider.
  useLayoutEffect(() => commitGate.publish(proof), [commitGate, proof]);
  const [binding] = useState(() => {
    let mounted = true;
    let currentProof = activeProof;
    // Keep the actual client identity stable through an unsettled same-auth refresh; each request
    // gets its own captured epoch, not a getter that can accidentally authorize its successor.
    const isProofCurrent = (opening: RootSessionProof | undefined) =>
      mounted &&
      opening !== undefined &&
      opening.access !== undefined &&
      currentProof === opening &&
      store.getSnapshot() === opening &&
      opening.identityEpoch === confirmed.identityEpoch &&
      sameSessionAuthority(opening.authority, confirmed.authority);
    const apiUrl = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__);
    const auth = {
      usesBrowserCookies: Platform.OS === 'web',
      getCookie: () => authClient.getCookie(),
      captureRequestCurrent: () => {
        const opening = store.getSnapshot();
        return () => isProofCurrent(opening);
      },
      captureUnauthorized: () =>
        isProofCurrent(store.getSnapshot()) ? captureRegisteredSessionRecheck() : undefined,
    };
    const options = Object.freeze({ auth: Object.freeze(auth) });
    const client = createApiClient(apiUrl, options);
    const receiptHealthClient = createActorBoundReceiptHealthClient(apiUrl, options);
    const transport = Object.freeze({ client, baseUrl: apiUrl, options });
    // Native connection evidence belongs to this settled identity/provider lifetime.
    // Guests keep the existing auth flow, including an offline sign-out transition.
    const connectivity =
      signedIn && Platform.OS !== 'web'
        ? createNetInfoConnectivityPort(apiUrl, { allowLoopbackHttp: __DEV__ })
        : undefined;
    return {
      client,
      receiptHealthClient,
      transport,
      connectivity,
      isProofCurrent,
      activate: () => {
        mounted = true;
      },
      retire: () => {
        mounted = false;
      },
      commitProof: (proof: RootSessionProof | undefined) => {
        currentProof = proof;
      },
    };
  });
  useLayoutEffect(() => {
    binding.activate();
    return binding.retire;
  }, [binding]);
  useLayoutEffect(() => {
    binding.commitProof(activeProof);
    const unregister =
      activeProof?.authority.kind === 'signed-in'
        ? registerSessionRefetch(refetch, () => binding.isProofCurrent(activeProof))
        : undefined;
    return () => {
      binding.commitProof(undefined);
      unregister?.();
    };
  }, [binding, refetch, activeProof]);

  // A confirmed guest remains in the same auth flow during a transient refresh. It has no
  // private route authority. A previous signed-in route is strictly hidden while unsettled.
  const privateCovered = signedIn !== undefined && !activeProof;
  return (
    <QueryProvider userId={signedIn?.userId} connectivity={binding.connectivity}>
      <RetireSessionCache />
      <ApiClientProvider client={binding.client}>
        <ReceiptHealthClientProvider client={binding.receiptHealthClient}>
          <ThemeProvider value={getNavigationTheme(mode)}>
            <RootSessionDispatchProvider
              proof={activeProof}
              isCurrent={binding.isProofCurrent}
              transport={binding.transport}
            >
              <WorkspaceSelectionHostProvider
                client={binding.client}
                isSettled={activeProof !== undefined}
                sessionId={signedIn?.sessionId}
              >
                <View
                  testID="root-session-route-boundary"
                  className="flex-1"
                  style={privateCovered ? { display: 'none' } : undefined}
                  pointerEvents={privateCovered ? 'none' : 'auto'}
                  accessibilityElementsHidden={privateCovered}
                  importantForAccessibility={privateCovered ? 'no-hide-descendants' : 'auto'}
                >
                  <WorkspaceStack access={access} userId={signedIn?.userId} />
                </View>
                {privateCovered ? cover : null}
              </WorkspaceSelectionHostProvider>
            </RootSessionDispatchProvider>
          </ThemeProvider>
          <ThemedStatusBar />
        </ReceiptHealthClientProvider>
      </ApiClientProvider>
    </QueryProvider>
  );
}
