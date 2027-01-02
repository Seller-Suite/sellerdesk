import { useApiClient } from '@repo/api-client';
import { Banner, Button, EmptyState, LoadingScreen, Screen } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';
import {
  createTeamSelectionVisit,
  newTeamVisitId,
  useSettingsReadConnection,
} from '@/settings/readAuthority';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { MEMBERS_COPY, MEMBERS_VIEW_PERMISSION } from './constants';
import { MembersScreen } from './membersScreen';
import type { MemberOpening } from './types';

const unavailable = () => null;
const noSubscription = () => () => undefined;
const noGeneration = () => 0;

/** Binds the actual read-only Team roster to root/selection, authoritative member, route focus,
 * foreground and real native/browser connectivity. No write gate or policy is changed. */
export type StagedTeamRoleAdmission = Readonly<{
  /** null closes admission; every reopen publishes a new, never-reused generation. */
  getSnapshot: () => number | null;
  subscribe: (notify: () => void) => () => void;
}>;

/** The existing production route keeps its original behavior and hard-off server gate. */
export function MembersRouteScreen({ roleStage }: { roleStage?: StagedTeamRoleAdmission } = {}) {
  const stageGeneration = useSyncExternalStore(
    roleStage?.subscribe ?? noSubscription,
    roleStage?.getSnapshot ?? unavailable,
    unavailable
  );
  const stagedEnabled =
    stageGeneration !== null && Number.isSafeInteger(stageGeneration) && stageGeneration >= 0;
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const session = proof?.authority.kind === 'signed-in' ? proof.authority : null;
  const client = useApiClient();
  const cache = useQueryClient();
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const { source, focus } = useSettingsReadConnection();
  const connection = useMemo(
    () => ({
      subscribe: source.connection.subscribe,
      getSnapshot: () => (root?.isCurrent(proof) === true ? source.connection.getSnapshot() : null),
    }),
    [root, proof, source]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const observer = useMemo(() => createTeamSelectionVisit(selectionProof), [selectionProof]);
  const selectionVisit = useSyncExternalStore(
    observer.subscribe,
    observer.getSnapshot,
    noGeneration
  );
  const [confirmedRootEpoch, setConfirmedRootEpoch] = useState<number | undefined>();
  if (proof && proof.identityEpoch !== confirmedRootEpoch)
    setConfirmedRootEpoch(proof.identityEpoch);
  const rootEpoch = proof?.identityEpoch ?? confirmedRootEpoch;
  // A semantic actor replacement retires the old visit even before the new member proof settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scopeKey = useMemo(() => newTeamVisitId(), [client, rootEpoch, selectionVisit]);
  const workspaceId = selectedWorkspace?.id;
  const permissions = selectedWorkspace?.permissions;
  const fingerprint = permissions?.slice().sort().join(',');
  const mayView = Boolean(permissions?.includes(MEMBERS_VIEW_PERMISSION));
  const renderedRootMatches = Boolean(proof?.access?.canUseWorkspace && session && root);
  const rootReady = renderedRootMatches && root?.isCurrent(proof) === true;
  const [, recheckRoot] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (renderedRootMatches && !rootReady)
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(proof) === true) recheckRoot();
      });
    return () => {
      mounted = false;
    };
  }, [renderedRootMatches, rootReady, root, proof]);
  const settled = Boolean(
    rootReady &&
    session &&
    isSelectionReady &&
    workspaceId &&
    selectionProof &&
    receipt?.workspaceId === workspaceId &&
    receipt.permissionFingerprint === fingerprint &&
    receipt.authority?.userId === session.userId &&
    receipt.authority.sessionId === session.sessionId &&
    receipt.authority.client === client
  );
  const capability = useWorkspaceWriteCapabilities({
    enabled: settled && mayView,
    visitId: scopeKey,
    connection,
  });
  const member = capability.capability;
  const verified =
    settled &&
    mayView &&
    focus !== null &&
    generation !== null &&
    member !== null &&
    member.workspaceId === workspaceId &&
    member.permissions.slice().sort().join(',') === fingerprint;
  const opening = useMemo<MemberOpening | null>(() => {
    if (!verified || !member || !root || !proof || !selectionProof || !receipt) return null;
    return {
      memberId: member.memberId,
      ...(roleStage
        ? {
            roleStage: {
              isCurrent: () =>
                stagedEnabled &&
                roleStage.getSnapshot() === stageGeneration &&
                member.permissions.includes('members.manage'),
              permissionFingerprint: member.permissions.slice().sort().join(','),
              currency: member.currency,
            },
          }
        : {}),
      isCurrent: () =>
        root.isCurrent(proof) &&
        selectionProof.getSnapshot() === receipt &&
        connection.getSnapshot() === generation &&
        source.getFocus() === focus &&
        capability.isCurrent(member),
      subscribe: (notify) => {
        const stopSelection = selectionProof.subscribe(notify);
        const stopConnection = connection.subscribe(notify);
        const stopCache = cache.getQueryCache().subscribe((event) => {
          // Query construction emits an unrelated 'added' during render; the
          // exact live cache verifier guards imperative callbacks independently.
          if (event.type === 'updated' || event.type === 'removed') notify();
        });
        const stopSession = authClient.$store?.atoms?.session?.listen(notify);
        return () => {
          stopSelection();
          stopConnection();
          stopCache();
          stopSession?.();
        };
      },
    }; // Captured immutable capability response is the only proof.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    verified,
    member,
    root,
    proof,
    selectionProof,
    receipt,
    cache,
    connection,
    generation,
    source,
    focus,
    roleStage,
    stageGeneration,
    stagedEnabled,
  ]);
  const [last, setLast] = useState<{ key: string; workspaceId: string } | null>(null);
  const candidate = settled && workspaceId ? { key: scopeKey, workspaceId } : null;
  if (candidate && (last?.key !== candidate.key || last.workspaceId !== candidate.workspaceId))
    setLast(candidate);
  const bound = candidate ?? (last?.key === scopeKey ? last : null);
  if (settled && !mayView)
    return (
      <Screen>
        <EmptyState description={MEMBERS_COPY.deniedDescription} title={MEMBERS_COPY.deniedTitle} />
      </Screen>
    );
  const retryProof = () => {
    if (
      settled &&
      root?.isCurrent(proof) &&
      selectionProof?.getSnapshot() === receipt &&
      generation !== null &&
      connection.getSnapshot() === generation
    )
      void capability.refresh();
  };
  const authorityError =
    settled && mayView && !opening ? (
      generation === null ? (
        <Screen>
          <Banner tone="info">{MEMBERS_COPY.readUnavailable}</Banner>
        </Screen>
      ) : capability.error ? (
        isPrivateReadRefusal(capability.error) ? (
          <Screen>
            <EmptyState
              description={MEMBERS_COPY.deniedDescription}
              title={MEMBERS_COPY.deniedTitle}
            />
          </Screen>
        ) : (
          <Screen>
            <Banner tone="error">{MEMBERS_COPY.loadFailed}</Banner>
            <Button label={MEMBERS_COPY.retry} onPress={retryProof} variant="secondary" />
          </Screen>
        )
      ) : null
    ) : null;
  if (!bound || (workspaceId && workspaceId !== bound.workspaceId))
    return authorityError ?? <LoadingScreen />;
  return (
    <MembersScreen
      key={bound.key}
      ready={Boolean(opening)}
      readOnly={
        roleStage ? !stagedEnabled || !opening?.roleStage?.isCurrent() : Platform.OS !== 'web'
      }
      roleOnly={roleStage !== undefined}
      opening={opening}
      authorityError={authorityError}
      scopeKey={bound.key}
      workspaceId={bound.workspaceId}
    />
  );
}
