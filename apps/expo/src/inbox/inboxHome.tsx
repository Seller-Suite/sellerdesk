import { useApiClient } from '@repo/api-client';
import { Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { matchesInboxSelection } from './lifecycle/hostProofs';
import { InboxLifecycleHost } from './lifecycle/inboxLifecycleHost';
import { getPermissionFingerprint, isInboxLifecycleAvailable } from './lifecycle/utils';
import { INBOX_QUERY_ROOT } from './received/constants';
import { ReceivedInbox } from './received/receivedInbox';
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
  const selectionCurrent = !lifecycleAvailable || matchesInboxSelection(receipt, expected);
  const visitReady =
    sessionCoherent &&
    isSelectionReady &&
    Boolean(selectedWorkspace) &&
    canRead &&
    selectionCurrent;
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
  const visit = useMemo(
    () => createInboxVisit(latch),
    // A new mount starts whenever the identity's latch changes or readiness is regained; the visit reads neither.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [latch, visitReady, lifecycleAvailable ? expected.generation : null]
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
    !sessionSettled ||
    !isSelectionReady ||
    !userId ||
    !sessionId ||
    !selectedWorkspace ||
    !selectionCurrent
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
      </View>
    );
  }
  const inbox = (
    <ReceivedInbox
      key={visit.id}
      scope={{
        userId,
        workspaceId: selectedWorkspace.id,
        visitId: visit.id,
        timezone: selectedWorkspace.timezone,
        canMarkRead: canReply,
      }}
    />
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
