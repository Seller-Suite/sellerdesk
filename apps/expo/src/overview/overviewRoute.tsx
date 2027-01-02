import { ApiError, useApiClient } from '@repo/api-client';
import { UserRole } from '@repo/contracts';
import { Banner, EmptyState, LoadingScreen, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { AccountPanel } from './components/accountPanel';
import { overviewActorBoundReadinessMounted, OVERVIEW_STRINGS } from './constants';
import {
  createNativeOverviewConnection,
  createOverviewConnection,
} from './hooks/overviewConnection';
import {
  useGuardedOverviewReadiness,
  type OverviewOpening,
} from './hooks/useGuardedOverviewReadiness';
import { OverviewScreen } from './overviewScreen';
import type { OverviewAccount, OverviewWorkspace, OverviewReadState } from './types';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { buildOverviewScopeKey, canReadReadiness, isPrivateOverviewAvailable } from './utils';

const noSubscription = () => () => undefined;
const unavailable = () => null;

/** A settled different workspace/grant/account/client starts a new visit even on A→B→A.
 * A temporary null readiness receipt alone does not reset an actual refusal. */
function createOverviewSelectionVisit() {
  let previous: WorkspaceSelectionReceipt | null = null;
  let serial = 0;
  return {
    observe(next: WorkspaceSelectionReceipt | null) {
      if (!next?.authority) return;
      if (
        !previous ||
        previous.workspaceId !== next.workspaceId ||
        previous.permissionFingerprint !== next.permissionFingerprint ||
        previous.authority?.userId !== next.authority.userId ||
        previous.authority?.sessionId !== next.authority.sessionId ||
        previous.authority?.client !== next.authority.client
      )
        serial++;
      previous = next;
    },
    serial: () => serial,
  };
}
function NativeOverviewUnavailable({ account }: { account: OverviewAccount }) {
  return (
    <Screen testID="overview-native-unavailable">
      <Text accessibilityRole="header" variant="title">
        {OVERVIEW_STRINGS.title}
      </Text>
      <Banner tone="info">{`${OVERVIEW_STRINGS.nativeUnavailableTitle}. ${OVERVIEW_STRINGS.nativeUnavailableDescription}`}</Banner>
      <AccountPanel account={account} />
    </Screen>
  );
}

/** Actual route. Root and selection proof are not inferred from a rendered user or old business
 * preference. A verified focus/network event can retire a retained callback before React commits. */
export function OverviewRoute() {
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const session = authClient.useSession();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const [selectionVisits] = useState(createOverviewSelectionVisit);
  const readSelection = useCallback(() => {
    const current = selectionProof?.getSnapshot() ?? null;
    selectionVisits.observe(current);
    return current;
  }, [selectionProof, selectionVisits]);
  const listenSelection = useCallback(
    (notify: () => void) =>
      selectionProof?.subscribe(() => {
        readSelection();
        notify();
      }) ?? noSubscription(),
    [selectionProof, readSelection]
  );
  const receipt = useSyncExternalStore(listenSelection, readSelection, unavailable);
  const [browser] = useState(createOverviewConnection);
  const native = useNativeConnectionProof();
  const nativeSource = useMemo(() => createNativeOverviewConnection(native), [native]);
  const source = Platform.OS === 'web' ? browser : nativeSource;
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );
  const networkGeneration = useSyncExternalStore(source.subscribe, source.getSnapshot, unavailable);
  const user = session.data?.user;
  const sessionData = session.data?.session;
  const authority = rootProof?.authority;
  const renderedRootMatches = Boolean(
    user?.id &&
    sessionData?.id &&
    sessionData.userId === user.id &&
    authority?.kind === 'signed-in' &&
    authority.userId === user.id &&
    authority.sessionId === sessionData.id &&
    rootProof?.access?.canUseWorkspace &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const rootReady = renderedRootMatches && root?.isCurrent(rootProof) === true;
  const [, recheckRoot] = useReducer((epoch: number) => epoch + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (renderedRootMatches && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(rootProof) === true) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRootMatches, root, rootProof, rootReady]);

  const fingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const selectionCurrent = useCallback(
    () =>
      Boolean(
        renderedRootMatches &&
        root?.isCurrent(rootProof) === true &&
        isSelectionReady &&
        receipt?.authority &&
        receipt.workspaceId === selectedWorkspace?.id &&
        receipt.permissionFingerprint === fingerprint &&
        receipt.authority.client === client &&
        receipt.authority.userId === user?.id &&
        receipt.authority.sessionId === sessionData?.id &&
        selectionProof?.getSnapshot() === receipt
      ),
    [
      renderedRootMatches,
      root,
      rootProof,
      isSelectionReady,
      receipt,
      selectedWorkspace?.id,
      fingerprint,
      client,
      user?.id,
      sessionData?.id,
      selectionProof,
    ]
  );
  const connection = useMemo(
    () => ({
      subscribe(listener: () => void) {
        const stopSource = source.subscribe(listener);
        const stopSelection = selectionProof?.subscribe(listener);
        return () => {
          stopSource();
          stopSelection?.();
        };
      },
      getSnapshot: () => (selectionCurrent() ? source.getSnapshot() : null),
    }),
    [source, selectionProof, selectionCurrent]
  );
  const opening = useMemo<OverviewOpening | null>(() => {
    if (
      !selectionCurrent() ||
      networkGeneration === null ||
      !selectedWorkspace ||
      !user ||
      !sessionData
    )
      return null;
    const generation = networkGeneration;
    return {
      workspaceId: selectedWorkspace.id,
      userId: user.id,
      sessionId: sessionData.id,
      generation,
      connection,
      isCurrent: () => connection.getSnapshot() === generation,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, networkGeneration, rootReady]);
  const refreshAccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }, [queryClient]);

  const account: OverviewAccount | null =
    user?.id && sessionData?.id
      ? {
          name: user.name,
          email: user.email,
          username: user.username ?? undefined,
          isAdmin: Boolean(user.emailVerified && 'role' in user && user.role === UserRole.ADMIN),
        }
      : null;
  const candidate =
    selectionCurrent() && rootProof && account && user && sessionData && selectedWorkspace
      ? {
          key:
            buildOverviewScopeKey({
              userId: user.id,
              sessionId: sessionData.id,
              sessionUserId: sessionData.userId,
              clientRevision: revision,
              workspaceId: selectedWorkspace.id,
              permissions: selectedWorkspace.permissions,
            }) +
            ':' +
            rootProof.identityEpoch +
            ':' +
            selectionVisits.serial(),
          workspace: selectedWorkspace,
          account,
        }
      : null;
  const [previous, setPrevious] = useState<typeof candidate>(null);
  if (candidate && previous?.key !== candidate.key) setPrevious(candidate);
  // The actual root retains the provider through same-auth transient refresh. Keep the
  // originating visit's refusal latch mounted but show only a loading cover until proof returns.
  const scope =
    candidate ?? (!rootReady || !isSelectionReady || selectedWorkspace ? previous : null);
  const nativeCover = !isPrivateOverviewAvailable(Platform.OS, networkGeneration !== null);
  // Keep an established private visit mounted across a native connectivity/foreground outage,
  // but render its account-only cover. This retains genuine late refusals and no private fields.
  if (!scope && nativeCover)
    return rootReady && account ? (
      <NativeOverviewUnavailable account={account} />
    ) : (
      <LoadingScreen />
    );
  if (!scope) {
    return rootReady && isSelectionReady && account && !selectedWorkspace ? (
      <Screen testID="overview-no-business">
        <EmptyState
          description={OVERVIEW_STRINGS.noBusinessDescription}
          title={OVERVIEW_STRINGS.noBusinessTitle}
        />
        <AccountPanel account={account} />
      </Screen>
    ) : (
      <Screen testID="overview-loading">
        <LoadingScreen />
      </Screen>
    );
  }
  const scopeReady = rootReady && candidate?.key === scope.key && selectionCurrent();
  return (
    <OverviewVisit
      key={scope.key}
      workspace={scope.workspace}
      account={scope.account}
      scopeKey={scope.key}
      opening={scopeReady ? opening : null}
      connection={connection}
      rootReady={scopeReady}
      nativeCover={nativeCover}
      onAccessLost={refreshAccess}
      offline={networkGeneration === null && source.isFocused() && scopeReady}
    />
  );
}

function OverviewVisit({
  workspace,
  account,
  scopeKey,
  opening,
  connection,
  rootReady,
  nativeCover,
  onAccessLost,
  offline,
}: {
  workspace: OverviewWorkspace;
  account: OverviewAccount;
  scopeKey: string;
  opening: OverviewOpening | null;
  connection: OverviewOpening['connection'];
  rootReady: boolean;
  nativeCover: boolean;
  onAccessLost: () => void;
  offline: boolean;
}) {
  const visit = usePrivateReadVisit(onAccessLost);
  const eligible = Boolean(opening?.isCurrent() && rootReady && !visit.refused);
  const access = useWorkspaceWriteCapabilities({
    enabled: eligible,
    visitId: scopeKey,
    connection,
    onAccessRefused: visit.refuse,
  });
  const capability = access.capability;
  const capabilityMismatch =
    (capability !== null && capability.workspaceId !== workspace.id) ||
    (access.error instanceof Error &&
      ['Workspace capability scope changed.', 'Unexpected workspace capability response.'].includes(
        access.error.message
      )) ||
    (access.error instanceof ApiError && access.error.code === 'response_workspace_mismatch');
  const refuseVisit = visit.refuse;
  useLayoutEffect(() => {
    if (capabilityMismatch) refuseVisit();
  }, [capabilityMismatch, refuseVisit]);
  const actorCurrent = Boolean(
    eligible &&
    capability &&
    !capabilityMismatch &&
    access.isCurrent(capability) &&
    visit.isCurrent()
  );
  const retryToken = {};
  const retryRegistration = useRef<object | null>(null);
  useLayoutEffect(() => {
    retryRegistration.current = eligible && access.error ? retryToken : null;
    return () => {
      if (retryRegistration.current === retryToken) retryRegistration.current = null;
    };
  });
  const capabilityState: OverviewReadState<WorkspaceWriteCapabilities> =
    actorCurrent && capability
      ? { kind: 'data', data: capability }
      : offline
        ? { kind: 'offline' }
        : eligible && access.error
          ? {
              kind: 'error',
              retry: () => {
                if (
                  retryRegistration.current !== retryToken ||
                  !opening?.isCurrent() ||
                  !visit.isCurrent()
                )
                  return;
                retryRegistration.current = null;
                void access.refresh();
              },
            }
          : { kind: 'loading' };
  const refused =
    visit.refused ||
    capabilityMismatch ||
    (access.error instanceof ApiError && [401, 403, 404].includes(access.error.status));
  const allowed = canReadReadiness(workspace.permissions);
  const readinessEnabled = overviewActorBoundReadinessMounted() && allowed;
  const readiness = useGuardedOverviewReadiness({
    enabled: readinessEnabled && actorCurrent && !refused,
    scopeKey,
    opening,
    capability: actorCurrent ? capability : null,
    isCapabilityCurrent: access.isCurrent,
    visit,
  });
  const readinessState = !readinessEnabled
    ? ({ kind: 'unavailable' } as const)
    : offline
      ? ({ kind: 'offline' } as const)
      : actorCurrent
        ? readiness
        : ({ kind: 'loading' } as const);
  if (nativeCover && rootReady) return <NativeOverviewUnavailable account={account} />;
  return (
    <OverviewScreen
      workspace={workspace}
      account={account}
      ready={rootReady}
      refused={refused}
      actorCurrent={actorCurrent}
      capabilities={capabilityState}
      readiness={readinessState}
      readinessAllowed={allowed}
      isNavigationCurrent={() =>
        Boolean(opening?.isCurrent() && visit.isCurrent() && access.isCurrent(capability))
      }
    />
  );
}
