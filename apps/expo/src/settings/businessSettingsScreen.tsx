import { useApiClient } from '@repo/api-client';
import { Banner, Button, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { usePrivateReadVisit, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { BusinessSettingsForm } from './businessSettingsForm';
import { BUSINESS_SETTINGS_PERMISSION, BUSINESS_SETTINGS_STRINGS as STRINGS } from './constants';
import { useBusinessSettings, useSaveGate, type SaveGate } from './hooks';

type Scope = {
  scopeKey: string;
  workspaceId: string;
  visit: PrivateReadVisit;
  /** This visit's save lock and unknown-outcome pause; it outlives any one form. */
  saveGate: SaveGate;
  /** Reports whether the authenticated scope this instance was opened under is still the live, settled one. */
  isAuthorized: () => boolean;
};

/** Shown while the session, workspace selection or permissions are not settled; no private data is on screen. */
function LoadingSettings() {
  return (
    <View accessibilityLabel={STRINGS.loading} accessibilityRole="progressbar" className="p-4">
      <Text className="text-muted-foreground">{STRINGS.loading}</Text>
    </View>
  );
}

/** Shown when the caller may not use the settings; it replaces every settings view. */
function AccessDenied() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">{STRINGS.denied}</Text>
    </View>
  );
}

/** Loads the settings for one authorization visit and shows the right state: failed with retry, or the form. */
function WorkspaceBusinessSettings({
  scopeKey,
  workspaceId,
  visit,
  saveGate,
  isAuthorized,
}: Scope) {
  const { query, isActive } = useBusinessSettings(scopeKey, workspaceId, visit, isAuthorized);
  const [formEpoch, setFormEpoch] = useState(0);

  if (query.isPending) return <LoadingSettings />;
  if (query.isError) {
    return (
      <View className="gap-3 p-4">
        <Banner tone="error">{STRINGS.loadFailed}</Banner>
        <Button label={STRINGS.retry} onPress={() => void refreshLatest()} variant="secondary" />
      </View>
    );
  }

  /**
   * Fetches the latest settings from the server, and only when that succeeds for this same visit with
   * no save in flight does it lift an unknown-outcome pause and restart the form from the answer.
   */
  async function refreshLatest() {
    if (!isActive() || saveGate.inFlight) return;
    const result = await query.refetch();
    if (result.status !== 'success' || !isActive() || saveGate.inFlight) return;
    saveGate.set({ unknown: false });
    setFormEpoch((epoch) => epoch + 1);
  }

  return (
    <Screen contentContainerClassName="p-4 lg:p-6">
      <BusinessSettingsForm
        key={formEpoch}
        isCurrent={isActive}
        onReload={() => void refreshLatest()}
        saveGate={saveGate}
        settings={query.data}
        visit={visit}
        workspaceId={workspaceId}
      />
    </Screen>
  );
}

/** Owns one authorization visit: a refusal closes the settings until the authenticated scope really changes, and an unsettled session hides them. */
function ScopedBusinessSettings({
  scopeKey,
  workspaceId,
  isAuthorized,
  ready,
}: Omit<Scope, 'visit' | 'saveGate'> & { ready: boolean }) {
  const queryClient = useQueryClient();
  const visit = usePrivateReadVisit(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const saveGate = useSaveGate();
  if (!ready) return <LoadingSettings />;
  if (visit.refused) return <AccessDenied />;
  return (
    <WorkspaceBusinessSettings
      isAuthorized={isAuthorized}
      saveGate={saveGate}
      scopeKey={scopeKey}
      visit={visit}
      workspaceId={workspaceId}
    />
  );
}

/**
 * The route owns a session-, transport-, workspace- and permission-bound instance. Any change of
 * user, session, API client, workspace or permission set remounts it with a new visit and a new cache
 * scope; a refetching or failed session hides the settings instead of leaving them on screen.
 */
export function BusinessSettingsScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });

  // The session must name one coherent identity: a user, a session, and that session belonging to that user.
  const isCoherent = Boolean(
    data?.user.id && data.session?.id && data.session.userId === data.user.id && selectedWorkspace
  );
  const permissions = selectedWorkspace?.permissions ?? [];
  const hasPermission = permissions.includes(BUSINESS_SETTINGS_PERMISSION);
  const ready = !isPending && !isRefetching && !error && isSelectionReady && isCoherent;
  const scopeKey =
    isCoherent && selectedWorkspace
      ? JSON.stringify([
          data?.user.id,
          data?.session.id,
          revision,
          selectedWorkspace.id,
          [...permissions].sort(),
        ])
      : undefined;

  // The latest settled, permitted scope, read by retained callbacks at the moment they run.
  const liveScope = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    liveScope.current = ready && hasPermission ? scopeKey : undefined;
  });
  const isAuthorized = useMemo(
    () => () => scopeKey !== undefined && liveScope.current === scopeKey,
    [scopeKey]
  );

  if (!isCoherent || !selectedWorkspace || scopeKey === undefined) return <LoadingSettings />;
  if (!hasPermission) return ready ? <AccessDenied /> : <LoadingSettings />;
  return (
    <ScopedBusinessSettings
      key={scopeKey}
      isAuthorized={isAuthorized}
      ready={ready}
      scopeKey={scopeKey}
      workspaceId={selectedWorkspace.id}
    />
  );
}
