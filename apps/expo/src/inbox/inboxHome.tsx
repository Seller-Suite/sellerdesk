import { useApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { InboxFilterControl, useInboxFilters } from './filters';
import { createInboxReaderMemory } from './received/readerMemory';
import type { InboxActionOpening } from './received/actionOpening';
import { matchesInboxSelection } from './lifecycle/hostProofs';
import { InboxLifecycleHost } from './lifecycle/inboxLifecycleHost';
import { getPermissionFingerprint, isInboxLifecycleAvailable } from './lifecycle/utils';
import { INBOX_QUERY_ROOT } from './received/constants';
import { useInboxActionOpening } from './received/actionOpening';
import { MemberProofGate } from './received/memberProof';
import { ReceivedInbox } from './received/receivedInbox';
import type { InboxReaderMemory } from './received/types';
import { receivedStrings } from './received/strings';
import {
  createIdentityRegistry,
  createInboxVisit,
  InboxVisitProvider,
  useVisitRegistered,
} from './received/visit';

const emptySelection = () => null;
const noSelectionSubscription = () => () => undefined;

// Unified Inbox route content. It reads only inside one visit (one mount of one identity). The identity is who is signed in,
// which workspace and permissions, and which API client and query cache serve them; a refusal (a real 401 or 403) latches the
// identity, and the latch survives every temporary loss of readiness. A mount is ready only when the session is settled and
// coherent (not loading, not refetching, no error, the session belongs to the user) and the workspace selection is ready.
// Losing readiness retires the mount and removes its private cached reads before paint; regaining it starts a new mount with
// fresh reads under the same latch. A different identity gets its own latch, so nothing from an earlier user, session,
// workspace, client or permission set is shown or sent, and a late refusal from an older identity cannot close the new one.
export function InboxHome() {
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [identities] = useState(createIdentityRegistry);
  const sessionSettled = !isPending && !isRefetching && !error;
  const sessionCoherent =
    sessionSettled &&
    Boolean(data?.user.id) &&
    Boolean(data?.session.id) &&
    data?.session.userId === data?.user.id;
  const userId = sessionCoherent ? data?.user.id : undefined;
  const sessionId = sessionCoherent ? data?.session.id : undefined;
  const workspaceId = selectedWorkspace?.id;
  const canRead = Boolean(selectedWorkspace?.permissions.includes('inbox.read'));
  const canReply = Boolean(selectedWorkspace?.permissions.includes('inbox.reply'));
  const lifecycleAvailable = isInboxLifecycleAvailable(Platform.OS);
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSelectionSubscription,
    selectionProof?.getSnapshot ?? emptySelection,
    emptySelection
  );
  const expected = {
    userId: userId ?? '',
    sessionId: sessionId ?? '',
    client,
    workspaceId: workspaceId ?? '',
    permissionFingerprint: getPermissionFingerprint(selectedWorkspace?.permissions ?? []),
    generation: receipt?.generation ?? -1,
  };
  const {
    opening: commandOpening,
    localOpening,
    connectionReady,
    rootProof,
  } = useInboxActionOpening(client, expected);
  const selectionCurrent = matchesInboxSelection(receipt, expected);
  const [, recheckRoot] = useReducer((n: number) => n + 1, 0);
  const openingCurrent = commandOpening.isCurrent();
  const localCurrent = localOpening.isCurrent();
  // Root's registration is committed in its parent's layout effect after child render.
  // Re-evaluate only this same immutable opening once the root commit is complete.
  useLayoutEffect(() => {
    if (openingCurrent || localCurrent) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active && (commandOpening.isCurrent() || localOpening.isCurrent())) recheckRoot();
    });
    return () => {
      active = false;
    };
  }, [openingCurrent, commandOpening, localCurrent, localOpening]);
  const visitReady =
    sessionCoherent &&
    isSelectionReady &&
    Boolean(selectedWorkspace) &&
    canRead &&
    selectionCurrent &&
    openingCurrent;
  // The identity is read from what the session and the selection say now, ready or not, so a temporary gap never changes it.
  const latch = identities.latchFor({
    client,
    queryClient,
    sessionId: data?.session.id,
    userId: data?.user.id,
    workspaceId,
    canRead,
    canReply,
  });
  const denied = useSyncExternalStore(latch.subscribe, latch.isDenied, latch.isDenied);
  const selectionMemory = useMemo<InboxReaderMemory>(
    () => createInboxReaderMemory(),
    // Root and selection replacements deliberately discard the previous conversation id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [latch, receipt, rootProof]
  );
  const visit = useMemo(
    () => createInboxVisit(latch, commandOpening.isCurrent),
    // A new mount starts whenever the identity's latch changes or readiness is regained; the visit reads neither.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [latch, visitReady, lifecycleAvailable ? expected.generation : null, commandOpening]
  );

  // Registers a ready visit before the screen is painted and, when it ends, retires it and drops everything it cached.
  // A visit that is not ready is never registered, so it stays inactive and nothing can read or write for it.
  useLayoutEffect(() => {
    if (!visitReady) return;
    visit.activate();
    return () => {
      visit.retire();
      queryClient.removeQueries({
        predicate: (query) =>
          query.queryKey[0] === INBOX_QUERY_ROOT && query.queryKey[3] === visit.id,
      });
    };
  }, [visit, queryClient, visitReady]);

  const registered = useVisitRegistered(visit);

  if (
    sessionCoherent &&
    isSelectionReady &&
    selectedWorkspace &&
    selectionCurrent &&
    canRead &&
    denied
  ) {
    return (
      <View className="p-4" testID="inbox-access-changed">
        <Text accessibilityRole="alert">{receivedStrings.accessChanged}</Text>
      </View>
    );
  }
  const pureControls =
    localCurrent && selectionMemory.hasMemberProof() && !denied ? (
      <OfflineFilterControls
        memory={selectionMemory}
        localOpening={localOpening}
        isDenied={latch.isDenied}
      />
    ) : null;
  if (
    sessionCoherent &&
    isSelectionReady &&
    selectedWorkspace &&
    selectionCurrent &&
    canRead &&
    !connectionReady
  ) {
    return (
      <View className="gap-3 p-4" testID="inbox-offline">
        <Text accessibilityRole="alert">{receivedStrings.offline}</Text>
        <Button label={receivedStrings.refresh} disabled onPress={() => undefined} />
        {pureControls}
      </View>
    );
  }
  if (
    !sessionSettled ||
    !isSelectionReady ||
    !userId ||
    !sessionId ||
    !selectedWorkspace ||
    !selectionCurrent ||
    !openingCurrent
  ) {
    const sessionFailed = Boolean(error) || (sessionSettled && Boolean(data) && !userId);
    return (
      <View className="p-4" testID="inbox-loading">
        <Text accessibilityRole={sessionFailed ? 'alert' : 'progressbar'}>
          {sessionFailed ? receivedStrings.sessionUnconfirmed : receivedStrings.loadingInbox}
        </Text>
      </View>
    );
  }
  if (!canRead) {
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">{receivedStrings.noAccess}</Text>
      </View>
    );
  }
  if (!registered) {
    return (
      <View className="p-4" testID="inbox-loading">
        <Text accessibilityRole="progressbar">{receivedStrings.loadingInbox}</Text>
        {pureControls}
      </View>
    );
  }
  // Nothing is read until the server proves which member this session is in the selected workspace; every read then names it.
  const inbox = (
    <MemberProofGate
      key={visit.id}
      onProven={selectionMemory.markMemberProved}
      pendingContent={pureControls}
      scope={{
        userId,
        sessionId,
        workspaceId: selectedWorkspace.id,
        visitId: visit.id,
        timezone: selectedWorkspace.timezone,
        canMarkRead: canReply,
        commandOpening,
        permissionFingerprint: expected.permissionFingerprint,
      }}
    >
      {(provenScope) => <ReceivedInbox scope={provenScope} selectionMemory={selectionMemory} />}
    </MemberProofGate>
  );
  // Only the web route polls: native connectivity and focus are unproven, so a device keeps the unchanged read-only Inbox.
  return (
    <InboxVisitProvider visit={visit}>
      {lifecycleAvailable ? (
        <InboxLifecycleHost
          key={visit.id}
          visit={visit}
          selectionProof={selectionProof}
          expected={expected}
        >
          {inbox}
        </InboxLifecycleHost>
      ) : (
        inbox
      )}
    </InboxVisitProvider>
  );
}

/** Previously proved same-root controls only, while offline/reproving. Never mount any private readers here. */
function OfflineFilterControls({
  memory,
  localOpening,
  isDenied,
}: {
  memory: InboxReaderMemory;
  localOpening: InboxActionOpening;
  isDenied: () => boolean;
}) {
  const filters = useInboxFilters(
    {
      refused: isDenied(),
      isCurrent: () => !isDenied() && memory.hasMemberProof() && localOpening.isCurrent(),
    },
    undefined,
    memory.filters
  );
  return <InboxFilterControl filters={filters} datesOnly />;
}
