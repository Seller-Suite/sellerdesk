import { useApiClient, type ApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { Platform, View } from 'react-native';

import {
  nextSegmentVisitId,
  segmentIdentity,
  segmentLatchFor,
  useSegmentRefusal,
} from '@/customerSegments/access';
import { CUSTOMER_SEGMENT_MESSAGES } from '@/customerSegments/constants';
import { CustomerSegmentsScreen } from '@/customerSegments/customerSegmentsScreen';
import type { CustomerSegmentReader, CustomerSegmentScope } from '@/customerSegments/types';
import { canReadCustomerSegments, StaleSegmentRead } from '@/customerSegments/utils';
import { authClient } from '@/lib/authClient';
import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CUSTOMER_DIRECTORY_QUERY_KEY } from './constants';

type ReadControl = { signal?: AbortSignal; isCurrent: () => boolean };
/** Real integration must implement this port using the reviewed actor-bound segment API and F's
 * root-owned transport, invoking isCurrent immediately at dispatch (after async credential work)
 * and before/after body decode. A retired access refusal must retain sanitized status only. */
export type DirectorySegmentPort = {
  listTags: (
    scope: CustomerSegmentScope,
    input: Parameters<CustomerSegmentReader['listTags']>[1],
    control: ReadControl
  ) => ReturnType<CustomerSegmentReader['listTags']>;
  searchSegment: (
    scope: CustomerSegmentScope,
    input: Parameters<CustomerSegmentReader['searchSegment']>[1],
    control: ReadControl
  ) => ReturnType<CustomerSegmentReader['searchSegment']>;
};
/** Explicitly unbound today: no real API mount, native connection proof, or root session transport
 * is inferred. Only the future central route owner may provide this reviewed activation binding. */
export type DirectorySegmentBinding = Readonly<{
  client: ApiClient;
  connection: CapabilityConnectionProof;
  port: DirectorySegmentPort;
  isCurrent: (scope: CustomerSegmentScope) => boolean;
  subscribe: (notify: () => void) => () => void;
}>;

/** Default absence preserves the existing directory exactly; no capability or segment query occurs.
 * This prepared composition is deliberately not wired into CustomerDirectoryRoute until the
 * dedicated server route has merged and the actual root-bound browser transport is approved. */
export function CustomerDirectorySegments({
  children,
  binding,
}: PropsWithChildren<{ binding?: DirectorySegmentBinding }>) {
  if (!binding || Platform.OS !== 'web') return <>{children}</>;
  return <BoundDirectorySegments binding={binding}>{children}</BoundDirectorySegments>;
}

function BoundDirectorySegments({
  children,
  binding,
}: PropsWithChildren<{ binding: DirectorySegmentBinding }>) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  const identity =
    userId && sessionId && session.data?.session.userId === userId && selectedWorkspace
      ? segmentIdentity({
          userId,
          sessionId,
          workspaceId: selectedWorkspace.id,
          permissions: selectedWorkspace.permissions,
          clientRevision: 0,
        })
      : '';
  const onlineEpoch = useSyncExternalStore(
    binding.connection.subscribe,
    binding.connection.getSnapshot,
    () => null
  );
  const ready = Boolean(
    identity &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error &&
    isSelectionReady &&
    selectedWorkspace &&
    canReadCustomerSegments(selectedWorkspace.permissions) &&
    binding.client === client &&
    onlineEpoch !== null
  );
  // Keep same-auth refusals across temporary readiness, port replacement and directory/segment openings.
  const latch = segmentLatchFor(queryClient, client, client, identity);
  const refresh = useCallback(() => {
    void queryClient.cancelQueries({ queryKey: [CUSTOMER_DIRECTORY_QUERY_KEY] });
    queryClient.removeQueries({ queryKey: [CUSTOMER_DIRECTORY_QUERY_KEY] });
    if (userId)
      void queryClient.invalidateQueries({
        queryKey: [...WORKSPACES_QUERY_KEY, userId],
        exact: true,
      });
  }, [queryClient, userId]);
  const denied = useSegmentRefusal(latch, refresh);
  const [opening, setOpening] = useState(() => ({
    identity,
    client,
    binding,
    id: nextSegmentVisitId(),
    mode: 'directory' as 'directory' | 'segments' | 'tagMissing',
  }));
  const sameOpeningIdentity =
    opening.identity === identity && opening.client === client && opening.binding === binding;
  if (!sameOpeningIdentity)
    setOpening({ identity, client, binding, id: nextSegmentVisitId(), mode: 'directory' });
  const authority = useWorkspaceWriteCapabilities({
    enabled: ready && sameOpeningIdentity && !denied,
    visitId: opening.id,
    connection: binding.connection,
  });
  const supplied = authority.capability;
  const subscribe = useCallback(
    (notify: () => void) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(notify)),
    [queryClient]
  );
  const proofSnapshot = useCallback(
    () => supplied !== null && authority.isCurrent(supplied),
    [authority, supplied]
  );
  const proofCurrent = useSyncExternalStore(subscribe, proofSnapshot, () => false);
  const proof = proofCurrent ? supplied : null;
  useLayoutEffect(() => {
    if (isPrivateReadRefusal(authority.error)) latch.refuse();
  }, [authority.error, latch]);
  const scope = useMemo<CustomerSegmentScope | null>(
    () =>
      proof &&
      selectedWorkspace &&
      userId &&
      sessionId &&
      proof.workspaceId === selectedWorkspace.id &&
      [...proof.permissions].sort().join(',') ===
        [...selectedWorkspace.permissions].sort().join(',')
        ? {
            userId,
            sessionId,
            workspaceId: selectedWorkspace.id,
            memberId: proof.memberId,
            permissions: selectedWorkspace.permissions,
            clientRevision: 0,
          }
        : null,
    [proof, selectedWorkspace, userId, sessionId]
  );
  const rootCurrent = useSyncExternalStore(
    binding.subscribe,
    () => scope !== null && binding.isCurrent(scope),
    () => false
  );
  // Gate proof and bindMember in commit, never mutate the sticky latch from render.
  const token = useMemo(
    () => ({
      opening,
      binding,
      client,
      latch,
      proof,
      scope,
      onlineEpoch,
      rootCurrent,
      capabilityCurrent: authority.isCurrent,
      epoch: nextSegmentVisitId(),
    }),
    // A proof is an exact canonical object tied to its original hook attempt; the captured
    // checker must not be replaced by a later render's authority function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [opening, binding, client, latch, proof, scope, onlineEpoch, rootCurrent]
  );
  const [registration] = useState(() => {
    let committed: typeof token | null = null;
    const listeners = new Set<() => void>();
    return {
      get: () => committed,
      set(next: typeof token | null) {
        if (committed === next) return;
        committed = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  const registered = useSyncExternalStore(registration.subscribe, registration.get, () => null);
  const retired = useRef<typeof token | null>(null);
  useLayoutEffect(() => {
    registration.set(token);
    if (
      ready &&
      token.rootCurrent &&
      token.scope &&
      token.proof &&
      !latch.bindMember(token.scope.memberId)
    )
      latch.refuse();
    return () => {
      if (registration.get() === token) registration.set(null);
    };
  }, [token, ready, latch, registration]);
  // Current canonical capability, exact root transport, member, and monotonic connection proof.
  const current = useCallback(
    () =>
      Boolean(
        ready &&
        sameOpeningIdentity &&
        registration.get() === token &&
        retired.current !== token &&
        !latch.isRefused() &&
        token.scope &&
        token.proof &&
        onlineEpoch !== null &&
        binding.connection.getSnapshot() === onlineEpoch &&
        token.rootCurrent &&
        token.capabilityCurrent(token.proof) &&
        binding.isCurrent(token.scope)
      ),
    [ready, sameOpeningIdentity, token, latch, onlineEpoch, binding, registration]
  );
  const move = (mode: typeof opening.mode) => {
    if (registration.get() !== token || retired.current === token) return;
    if (mode !== 'directory' && !current()) return;
    retired.current = token;
    setOpening({ ...opening, id: nextSegmentVisitId(), mode });
  };
  const reader = useMemo<CustomerSegmentReader>(() => {
    const guard = (workspaceId: string, expectedMemberId: string, signal?: AbortSignal) => {
      const isCurrent = () =>
        !signal?.aborted &&
        current() &&
        token.scope?.workspaceId === workspaceId &&
        token.scope?.memberId === expectedMemberId;
      if (!isCurrent() || !token.scope) throw new StaleSegmentRead();
      return { scope: token.scope, control: { signal, isCurrent } };
    };
    return {
      async listTags(workspaceId, input, { signal }) {
        const { scope, control } = guard(workspaceId, input.expectedMemberId, signal);
        const result = await binding.port.listTags(scope, input, control);
        if (!control.isCurrent()) throw new StaleSegmentRead();
        return result;
      },
      async searchSegment(workspaceId, input, { signal }) {
        const { scope, control } = guard(workspaceId, input.expectedMemberId, signal);
        const result = await binding.port.searchSegment(scope, input, control);
        if (!control.isCurrent()) throw new StaleSegmentRead();
        return result;
      },
    };
  }, [token, current, binding]);
  const closeMissingTag = () => {
    if (!current()) {
      latch.refuse();
      return;
    }
    // All private reads and retained callbacks from the previous opening retire before rerender.
    retired.current = token;
    setOpening({ ...opening, id: nextSegmentVisitId(), mode: 'tagMissing' });
  };
  if (!sameOpeningIdentity || !identity) return <>{children}</>;
  if (denied || latch.isRefused())
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">{CUSTOMER_SEGMENT_MESSAGES.forbidden}</Text>
      </View>
    );
  if (opening.mode === 'directory')
    return (
      <View className="flex-1 min-h-0">
        {ready && proof && scope && rootCurrent && registered === token ? (
          <View className="items-start px-4 pt-2">
            <Button
              label="Customer segments"
              variant="secondary"
              onPress={() => move('segments')}
            />
          </View>
        ) : null}
        {children}
      </View>
    );
  return (
    <View className="flex-1 min-h-0">
      <View className="items-start px-4 pt-2">
        <Button label="Back to customers" variant="secondary" onPress={() => move('directory')} />
      </View>
      {opening.mode === 'tagMissing' ? (
        <View className="gap-3 p-4">
          <Text accessibilityRole="alert">{CUSTOMER_SEGMENT_MESSAGES.tagUnavailable}</Text>
          <Button label="Try again" onPress={() => move('segments')} />
        </View>
      ) : (
        <CustomerSegmentsScreen
          scope={scope}
          ready={ready && rootCurrent && registered === token && Boolean(proof)}
          reader={reader}
          access={{ latch, epoch: token.epoch, isCurrent: current, onOpeningLost: closeMissingTag }}
          onAccessLost={refresh}
        />
      )}
    </View>
  );
}
