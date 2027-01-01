import { ApiError, useApiClient } from '@repo/api-client';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  useCallback,
  useId,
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
import { useCurrentSettingsMember } from '@/settings/settingsLanding/hooks';
import { createSettingsLandingConnection } from '@/settings/settingsLanding/settingsLandingHost';
import { matchingSettingsMember } from '@/settings/settingsLanding/utils';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { REPORTS_COPY, ReportsScreen, ReportsUnavailable } from './reportsScreen';

const noSubscription = () => () => undefined;
const unavailableSnapshot = () => null;

function isRetryable(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof ApiError && (error.status === 429 || error.status >= 500))
  );
}

/**
 * Actual source-library route, not an analytics endpoint or a permission expansion. The existing
 * no-store capability reader provides current membership and the exact grants. This route reads
 * no source record or report itself; selected destinations load their own authorized records.
 *
 * Reuse the existing browser/focus and member-proof utilities. On native use only the
 * root-owned positive connection proof; the global online manager alone cannot authorize a read.
 */
export function ReportsRoute() {
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const session = authClient.useSession();
  const client = useApiClient();
  const router = useRouter();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailableSnapshot,
    unavailableSnapshot
  );
  const [source] = useState(createSettingsLandingConnection);
  const focus = useSyncExternalStore(
    source.connection.subscribe,
    source.getFocus,
    unavailableSnapshot
  );
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );

  const userId = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  const authority = proof?.authority;
  const coherent = Boolean(
    userId?.trim() &&
    sessionId?.trim() &&
    session.data?.session?.userId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const renderedRootMatches = Boolean(
    coherent &&
    root &&
    proof?.access?.canUseWorkspace &&
    authority?.kind === 'signed-in' &&
    authority.userId === userId &&
    authority.sessionId === sessionId
  );
  const rootReady = renderedRootMatches && root?.isCurrent(proof) === true;
  const [, recheckRoot] = useReducer((epoch: number) => epoch + 1, 0);
  useLayoutEffect(() => {
    // The root registration is committed by its parent layout effect, after this child.
    // Recheck that specific proof once after the commit, never optimistically.
    let mounted = true;
    if (renderedRootMatches && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(proof) === true) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRootMatches, root, proof, rootReady]);

  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const selectionMatches = Boolean(
    isSelectionReady &&
    selectedWorkspace &&
    selection?.authority &&
    selection.workspaceId === selectedWorkspace.id &&
    selection.permissionFingerprint === permissionFingerprint &&
    selection.authority.userId === userId &&
    selection.authority.sessionId === sessionId &&
    selection.authority.client === client
  );
  const isScopeCurrent = () =>
    rootReady &&
    root?.isCurrent(proof) === true &&
    focus !== null &&
    source.getFocus() === focus &&
    selectionMatches &&
    (selectionProof?.getSnapshot() ?? null) === selection;

  const native = useNativeConnectionProof();
  const physical = Platform.OS === 'web' ? source.connection : native;
  const physicalGeneration = useSyncExternalStore(
    physical?.subscribe ?? noSubscription,
    physical?.getSnapshot ?? unavailableSnapshot,
    unavailableSnapshot
  );
  // A connection belongs to this precise root, focus visit and physical generation. The old
  // predicate remains closed after a focus/network ABA, even if React batches both events.
  const connection = useMemo(
    () => ({
      subscribe(notify: () => void) {
        const stopFocus = source.connection.subscribe(notify);
        const stopPhysical =
          physical === source.connection ? undefined : physical?.subscribe(notify);
        return () => {
          stopFocus();
          stopPhysical?.();
        };
      },
      getSnapshot: () =>
        root?.isCurrent(proof) === true &&
        focus !== null &&
        source.getFocus() === focus &&
        physicalGeneration !== null &&
        physical?.getSnapshot() === physicalGeneration
          ? physicalGeneration
          : null,
    }),
    [root, proof, source, focus, physical, physicalGeneration]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailableSnapshot
  );
  const visitId = useId();
  // Keep the canonical capability visit mounted, including during connection and root retirement,
  // so a real late refusal cannot be forgotten by a temporary unmount.
  const access = useWorkspaceWriteCapabilities({
    enabled: isScopeCurrent(),
    visitId,
    connection,
  });
  const isAccessCurrent = () =>
    isScopeCurrent() && generation !== null && connection.getSnapshot() === generation;
  const actorProof = {
    capability: isAccessCurrent() ? access.capability : null,
    isCurrent: (candidate: typeof access.capability) =>
      isAccessCurrent() && access.isCurrent(candidate),
  };
  const member = useCurrentSettingsMember(
    matchingSettingsMember(selectedWorkspace, actorProof),
    actorProof
  );
  const retryRender = {};
  const retryRegistration = useRef<object | null>(null);
  useLayoutEffect(() => {
    retryRegistration.current = retryRender;
    return () => {
      if (retryRegistration.current === retryRender) retryRegistration.current = null;
    };
  });

  if (session.isPending || session.isRefetching || (renderedRootMatches && !rootReady)) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.checking,
          description: 'Source links stay hidden until your current access is verified.',
        }}
      />
    );
  }
  if (!coherent || !rootReady) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.sessionProblem,
          description: 'Open this page with a confirmed signed-in session.',
        }}
      />
    );
  }
  if (!isSelectionReady || focus === null) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.checking,
          description: 'Source links stay hidden until your current access is verified.',
        }}
      />
    );
  }
  if (!selectedWorkspace) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.noBusiness,
          description: 'Choose a business to review its available source screens.',
        }}
      />
    );
  }
  if (Platform.OS !== 'web' && !native) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.device,
          description:
            'This page cannot verify a current business connection on this device yet. No source records are requested.',
        }}
      />
    );
  }
  if (generation === null) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.offline,
          description: 'Reconnect to verify business access before opening a source.',
        }}
      />
    );
  }
  if (!selectionMatches || access.isPending) {
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.checking,
          description: 'Source links stay hidden until your current access is verified.',
        }}
      />
    );
  }
  if (!member) {
    if (isAccessCurrent() && isRetryable(access.error)) {
      return (
        <ReportsUnavailable
          notice={{
            title: REPORTS_COPY.unavailable,
            description:
              'No source link is available until the access check succeeds. Use Check membership again to retry.',
            retry: () => {
              if (retryRegistration.current !== retryRender || !isAccessCurrent()) return;
              retryRegistration.current = null;
              void access.refresh();
            },
          }}
        />
      );
    }
    return (
      <ReportsUnavailable
        notice={{
          title: REPORTS_COPY.refused,
          description:
            'Your current member access could not be verified. No source links or records are shown.',
        }}
      />
    );
  }

  return (
    <ReportsScreen
      key={JSON.stringify([
        userId,
        sessionId,
        selection?.generation,
        focus,
        generation,
        member.memberId,
      ])}
      permissions={member.permissions}
      isCurrent={() => actorProof.isCurrent(member)}
      onOpen={(href) => router.push(href)}
    />
  );
}
