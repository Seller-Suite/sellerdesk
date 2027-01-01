import { useApiClient } from '@repo/api-client';
import { EmptyState, LoadingScreen, Screen } from '@repo/ui';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { SETTINGS_LANDING_STRINGS as STRINGS } from './constants';
import { useCurrentSettingsMember } from './hooks';
import { SettingsLandingContent } from './settingsLandingContent';
import type { SettingsLandingActorProof, SettingsMembershipNotice } from './types';
import {
  buildSettingsLandingScopeKey,
  isNonBlank,
  matchingSettingsMember,
  resolveSettingsLandingState,
} from './utils';

/**
 * The staged Settings landing: links to existing settings, and an illustrative comparison for currently proved members with plan.view.
 * It reads nothing private and writes nothing. What it offers comes from the session and the permissions of the selected
 * business, and the integrator’s current member proof. The content is keyed by user, session, client, focus, business, member
 * and exact permissions, so any change of scope, a refetching or failed session, or a closed screen unmounts it, and a press kept from
 * an older render or an earlier visit is refused when it fires (see useGuardedSettingsOpen). The destinations enforce their own
 * access again.
 */
export function SettingsLandingScreen({
  actorProof,
  hostReady,
  isNavigationCurrent,
  membershipNotice,
}: {
  actorProof?: SettingsLandingActorProof;
  /** The actual route requires a settled root proof; direct staged callers keep their existing contract. */
  hostReady?: boolean;
  isNavigationCurrent?: () => boolean;
  membershipNotice?: SettingsMembershipNotice;
} = {}) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const router = useRouter();
  const client = useApiClient();
  const [clientBinding, setClientBinding] = useState({ client, generation: 0 });
  const clientGeneration =
    clientBinding.client === client ? clientBinding.generation : clientBinding.generation + 1;
  if (clientBinding.client !== client) setClientBinding({ client, generation: clientGeneration });
  const [focusEpoch, setFocusEpoch] = useState(0);
  const focused = useRef(false);
  const committedScopeKey = useRef<string | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      // A stacked screen may remain mounted while another route is on top. Every return is a new opening.
      committedScopeKey.current = undefined;
      focused.current = true;
      setFocusEpoch((epoch) => epoch + 1);
      return () => {
        focused.current = false;
        committedScopeKey.current = undefined;
      };
    }, [])
  );

  const workspaceId = selectedWorkspace?.id;
  const viewState = resolveSettingsLandingState({
    isPending,
    isRefetching,
    hasError: Boolean(error),
    userId: data?.user?.id,
    sessionId: data?.session?.id,
    sessionUserId: data?.session?.userId,
    isSelectionReady,
    hasWorkspace: isNonBlank(workspaceId),
  });

  // Only a settled, coherent session has a scope; every other state has none, so no earlier press can match it.
  const isSettled = viewState === 'ready' || viewState === 'noWorkspace';
  const candidate =
    viewState === 'ready' ? matchingSettingsMember(selectedWorkspace, actorProof) : null;
  const member = useCurrentSettingsMember(candidate, actorProof);
  const scopeKey =
    isSettled && data
      ? buildSettingsLandingScopeKey({
          userId: data.user.id,
          sessionId: data.session.id,
          sessionUserId: data.session.userId,
          clientGeneration,
          focusEpoch,
          memberId: member?.memberId,
          workspaceId: viewState === 'ready' ? workspaceId : undefined,
          permissions: viewState === 'ready' ? (selectedWorkspace?.permissions ?? []) : [],
        })
      : undefined;

  // The scope committed to the screen right now. Its cleanup clears it on unmount and before any scope change, so a press in
  // between has nothing to match.
  useLayoutEffect(() => {
    committedScopeKey.current = scopeKey;
    return () => {
      committedScopeKey.current = undefined;
    };
  }, [scopeKey]);
  /** Reads the committed scope at the moment a press runs, never a value captured by an older render. */
  const getCommittedScopeKey = useCallback(
    () => (focused.current ? committedScopeKey.current : undefined),
    []
  );
  const isDestinationCurrent = (href: Href) =>
    getCommittedScopeKey() === scopeKey &&
    (isNavigationCurrent?.() ?? true) &&
    (href === '/account-settings' || (member !== null && actorProof?.isCurrent(member) === true));
  /** Opens one settings destination on top of the landing, so back returns here. */
  const navigate = useCallback((href: Href) => router.push(href), [router]);

  if (hostReady === false || viewState === 'loading') return <LoadingScreen />;
  if (scopeKey === undefined) {
    return (
      <Screen contentContainerClassName="p-4 lg:p-6">
        <EmptyState
          description={STRINGS.sessionProblemDescription}
          icon="alertCircle"
          title={STRINGS.sessionProblemTitle}
        />
      </Screen>
    );
  }
  return (
    <SettingsLandingContent
      getCommittedScopeKey={getCommittedScopeKey}
      key={scopeKey}
      navigate={navigate}
      scopeKey={scopeKey}
      workspace={member !== null ? selectedWorkspace : undefined}
      workspaceUnconfirmed={viewState === 'ready' && member === null}
      isDestinationCurrent={isDestinationCurrent}
      membershipNotice={member === null ? membershipNotice : undefined}
    />
  );
}
