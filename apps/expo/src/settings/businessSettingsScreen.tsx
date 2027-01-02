import { useApiClient } from '@repo/api-client';
import { Banner, Button, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useReducer } from 'react';
import { Platform, View } from 'react-native';

import { useInboxActionOpening, type InboxActionOpening } from '@/inbox/received/actionOpening';
import { authClient } from '@/lib/authClient';
import { usePrivateReadVisit, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { BusinessSettingsForm } from './businessSettingsForm';
import { BUSINESS_SETTINGS_PERMISSION, BUSINESS_SETTINGS_STRINGS as STRINGS } from './constants';
import { useBusinessSettings, useSaveGate, type SaveGate } from './hooks';
import { useSettingsEditAccess } from './useSettingsEditAccess';
import { isSettingsEditSupported } from './utils';
import {
  stagedEditorCurrent,
  type StagedBusinessSettingsBinding,
  type StagedBusinessSettingsEditor,
} from './stagedBusinessSettingsWriter';

type Scope = {
  scopeKey: string;
  workspaceId: string;
  visit: PrivateReadVisit;
  readOpening: InboxActionOpening;
  viewOpening: InboxActionOpening;
  readReady: boolean;
  /** This visit's save lock and unknown-outcome pause; it outlives any one form. */
  saveGate: SaveGate;
  /** Reports whether the authenticated scope this instance was opened under is still the live, settled one. */
  isAuthorized: () => boolean;
  /** Whether the seller has edited during this visit; it outlives the view, like the save gate, so a pause can always be reconciled with a fresh proof. */
  isEditStarted: boolean;
  startEditing: () => void;
  /** Binds the visit to its initial server-attested member, even across a hidden view. */
  bindMember: (memberId: string) => boolean;
  stagedMode: boolean;
  stagedBinding?: StagedBusinessSettingsBinding;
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
  readOpening,
  viewOpening,
  readReady,
  saveGate,
  isAuthorized,
  isEditStarted,
  startEditing,
  bindMember,
  stagedMode,
  stagedBinding,
}: Scope) {
  const { query, isActive } = useBusinessSettings(
    workspaceId,
    visit,
    isAuthorized,
    bindMember,
    readOpening,
    viewOpening,
    readReady
  );
  const [formEpoch, setFormEpoch] = useState(0);
  const connection = useMemo(
    () => ({
      getSnapshot: () => (readOpening.isCurrent() ? 0 : null),
      subscribe: (notify: () => void) => {
        readOpening.signal.addEventListener('abort', notify);
        return () => readOpening.signal.removeEventListener('abort', notify);
      },
    }),
    [readOpening]
  );
  const access = useSettingsEditAccess({
    enabled: isEditStarted && !!query.data?.actorMemberId,
    expectedMemberId: query.data?.actorMemberId,
    visitId: scopeKey,
    workspaceId,
    visit,
    isSupported: stagedMode
      ? stagedEditorCurrent(stagedBinding)
      : isSettingsEditSupported(Platform.OS),
    connection: stagedMode ? connection : undefined,
    expectedCurrency: stagedMode ? query.data?.settings.currency : undefined,
  });

  if (query.isPending) return <LoadingSettings />;
  if (query.isError) {
    return (
      <View className="gap-3 p-4">
        <Banner tone="error">{STRINGS.loadFailed}</Banner>
        <Button label={STRINGS.retry} onPress={() => void retryLoad()} variant="secondary" />
      </View>
    );
  }

  /** Fetches the settings again after a failed load; it never lifts a paused save, because it carries no fresh proof. */
  async function retryLoad() {
    if (!isActive() || !readOpening.isCurrent() || saveGate.inFlight) return;
    await query.refetch();
  }

  /**
   * Reloads the latest settings after a conflict or an unknown outcome. It needs fresh authorized evidence first
   * (a new proof for this member), and only when the read then succeeds for this same visit, with that proof still
   * current and no save in flight, does it lift the pause and restart the form from the answer.
   */
  async function reloadLatest(): Promise<'reloaded' | 'noProof' | 'notLoaded'> {
    const canReload = () =>
      isActive() &&
      !saveGate.inFlight &&
      (!stagedMode || (!saveGate.unknown && stagedEditorCurrent(stagedBinding)));
    if (!canReload()) return 'notLoaded';
    const proof = await access.refresh();
    if (!proof || !canReload() || !readOpening.isCurrent()) return 'noProof';
    const result = await query.refetch();
    if (result.status !== 'success' || !canReload() || !readOpening.isCurrent()) return 'notLoaded';
    if (!access.isCurrent(proof)) return 'noProof';
    saveGate.set({ unknown: false });
    setFormEpoch((epoch) => epoch + 1);
    return 'reloaded';
  }

  return (
    <Screen contentContainerClassName="p-4 lg:p-6">
      <BusinessSettingsForm
        key={formEpoch}
        access={access}
        isCurrent={isActive}
        onEditStart={startEditing}
        onReload={reloadLatest}
        saveGate={saveGate}
        settings={query.data.settings}
        visit={visit}
        workspaceId={workspaceId}
        stagedMode={stagedMode}
        stagedBinding={stagedBinding}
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
  readOpening,
  viewOpening,
  readReady,
  stagedMode,
  stagedBinding,
}: Omit<Scope, 'visit' | 'saveGate' | 'isEditStarted' | 'startEditing' | 'bindMember'> & {
  ready: boolean;
}) {
  const queryClient = useQueryClient();
  const visit = usePrivateReadVisit(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const saveGate = useSaveGate();
  const member = useRef<string | null>(null);
  const bindMember = useCallback((memberId: string) => {
    const normalized = memberId.toLowerCase();
    if (member.current !== null && member.current !== normalized) return false;
    member.current = normalized;
    return true;
  }, []);
  // The proof a save needs is asked for only after the first edit, and stays for this visit (even across a hidden view).
  const [isEditStarted, setIsEditStarted] = useState(false);
  const startEditing = useCallback(() => setIsEditStarted(true), []);
  const [readBinding, setReadBinding] = useState({ opening: viewOpening, epoch: 0 });
  const readEpoch = readBinding.opening === viewOpening ? readBinding.epoch : readBinding.epoch + 1;
  if (readBinding.opening !== viewOpening)
    setReadBinding({ opening: viewOpening, epoch: readEpoch });
  if (visit.refused) return <AccessDenied />;
  if (!ready) return <LoadingSettings />;
  return (
    <WorkspaceBusinessSettings
      key={readEpoch}
      readOpening={readOpening}
      viewOpening={viewOpening}
      readReady={readReady}
      bindMember={bindMember}
      isAuthorized={isAuthorized}
      isEditStarted={isEditStarted}
      saveGate={saveGate}
      scopeKey={scopeKey}
      startEditing={startEditing}
      visit={visit}
      workspaceId={workspaceId}
      stagedMode={stagedMode}
      stagedBinding={stagedBinding}
    />
  );
}

/**
 * The route owns a session-, transport-, workspace- and permission-bound instance. Any change of
 * user, session, API client, workspace or permission set remounts it with a new visit and a new cache
 * scope; a refetching or failed session hides the settings instead of leaving them on screen.
 */
export function BusinessSettingsScreen({
  stagedEdit,
}: { stagedEdit?: StagedBusinessSettingsEditor } = {}) {
  // Once explicitly staged, removing the writer cannot fall through to the existing web editor.
  const [wasStaged, setWasStaged] = useState(stagedEdit !== undefined);
  if (stagedEdit && !wasStaged) setWasStaged(true);
  const stagedMode = wasStaged || stagedEdit !== undefined;
  const stageRegistration = useMemo(() => ({ editor: stagedEdit }), [stagedEdit]);
  const committedStage = useRef<typeof stageRegistration | undefined>(undefined);
  const [, recheckStage] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    committedStage.current = stageRegistration;
    if (stagedMode) recheckStage();
    return () => {
      if (committedStage.current === stageRegistration) committedStage.current = undefined;
    };
  }, [stageRegistration, stagedMode]);
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });

  // Preserve the visit's refusal and uncertain-write gate across a transiently hidden view.
  // A different confirmed identity, transport, workspace or permissions retires that visit.
  const userId = data?.user.id;
  const sessionId = data?.session?.id;
  const isCoherent = Boolean(userId && sessionId && data?.session?.userId === userId);
  const permissions = selectedWorkspace?.permissions ?? [];
  const { opening: readOpening, localOpening } = useInboxActionOpening(client, {
    userId: userId ?? '',
    sessionId: sessionId ?? '',
    workspaceId: selectedWorkspace?.id ?? '',
    permissionFingerprint: [...permissions].sort().join(','),
  });
  // Native is read-only. A web editor keeps its existing local draft across an ordinary
  // network loss, but neither it nor a native read may dispatch without current connection proof.
  const viewOpening = Platform.OS === 'web' && !stagedMode ? localOpening : readOpening;
  const stagedBinding = useMemo(
    () =>
      stagedEdit
        ? {
            editor: stagedEdit,
            writer: stagedEdit.writer,
            signal: readOpening.signal,
            isCurrent: () =>
              committedStage.current === stageRegistration &&
              readOpening.isCurrent() &&
              stagedEdit.isCurrent(),
          }
        : undefined,
    [stagedEdit, readOpening, stageRegistration]
  );
  const readReady = readOpening.isCurrent();
  const viewReady = viewOpening.isCurrent();
  const [, recheckCommittedRoot] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (!viewReady && !viewOpening.signal.aborted) {
      queueMicrotask(() => {
        if (mounted && viewOpening.isCurrent()) recheckCommittedRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [viewOpening, viewReady]);
  const hasPermission = permissions.includes(BUSINESS_SETTINGS_PERMISSION);
  const ready = !isPending && !isRefetching && !error && isSelectionReady && isCoherent;
  const observed =
    ready && selectedWorkspace
      ? {
          key: JSON.stringify([
            userId,
            sessionId,
            revision,
            selectedWorkspace.id,
            [...permissions].sort(),
          ]),
          workspaceId: selectedWorkspace.id,
          userId,
          sessionId,
          revision,
          hasPermission,
        }
      : undefined;
  const [prior, setPrior] = useState(observed);
  if (observed && observed.key !== prior?.key) setPrior(observed);
  const isUnsettled = Boolean(isPending || isRefetching || error || !isSelectionReady);
  const preserveVisit = Boolean(
    isUnsettled &&
    prior &&
    revision === prior.revision &&
    (!userId || userId === prior.userId) &&
    (!sessionId || sessionId === prior.sessionId)
  );
  const scope = observed ?? (preserveVisit ? prior : undefined);
  const scopeKey = scope?.key;
  if (!scope && prior) setPrior(undefined);

  // The latest settled, permitted scope, read by retained callbacks at the moment they run.
  const liveScope = useRef<object | undefined>(undefined);
  const scopeRegistration = useMemo(() => ({ scopeKey, viewOpening }), [scopeKey, viewOpening]);
  useLayoutEffect(() => {
    liveScope.current =
      ready && viewReady && hasPermission && observed ? scopeRegistration : undefined;
    return () => {
      if (liveScope.current === scopeRegistration) liveScope.current = undefined;
    };
  });
  const isAuthorized = () => liveScope.current === scopeRegistration && viewOpening.isCurrent();

  if (!scope || scopeKey === undefined) return <LoadingSettings />;
  if (!scope.hasPermission) return ready && observed ? <AccessDenied /> : <LoadingSettings />;
  return (
    <ScopedBusinessSettings
      key={scopeKey}
      isAuthorized={isAuthorized}
      readOpening={readOpening}
      viewOpening={viewOpening}
      readReady={readReady}
      ready={ready && viewReady && Boolean(observed)}
      scopeKey={scopeKey}
      workspaceId={scope.workspaceId}
      stagedMode={stagedMode}
      stagedBinding={stagedBinding}
    />
  );
}
