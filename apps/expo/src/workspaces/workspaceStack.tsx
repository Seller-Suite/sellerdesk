import { Button, LoadingScreen, Text } from '@repo/ui';
import { Stack } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import type { RouteAccess } from '@/auth/types';
import { NO_WORKSPACES } from '@/shell/constants';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import {
  useWorkspaceSelectionHost,
  useWorkspaceSelectionSettled,
} from '@/shell/workspaceSelectionHost';
import { workspaceSelectionStorage } from '@/shell/workspaceSelectionStorage';

import { useWorkspaces } from './hooks/useWorkspaces';

export type WorkspaceStackProps = {
  access: RouteAccess;
  userId?: string;
  /** True while the session itself failed to refresh; the stack then offers a retry instead of loading for ever. */
  isSessionFailed?: boolean;
  /** Reads the session again; the retry offered for a failed session. */
  onRetrySession?: () => void;
};

/** What the last settled list decided for one user: whether the seller has a workspace, so the routes can stay put while the session is in doubt. */
type KnownRouting = { userId: string | undefined; hasWorkspace: boolean };

// Sends every signed-in seller without a workspace to setup; email verification is not required, so a social sign-in with an unverified email is not held back.
// Setup stays open once a workspace exists, so the switcher's Create business entry can reach it; the (workspace) group opens for a seller with a workspace.
// While the workspace list loads, the workspace screens stay mounted under a loading cover, so a deep link or a
// router.replace('/inbox') right after sign-in is never lost; the guards then settle on setup or the inbox.
export function WorkspaceStack({
  access,
  userId,
  isSessionFailed = false,
  onRetrySession,
}: WorkspaceStackProps) {
  const canCheckWorkspaces = access.canUseWorkspace;
  const workspaces = useWorkspaces({ enabled: canCheckWorkspaces, userId });
  const host = useWorkspaceSelectionHost();
  const isSessionSettled = useWorkspaceSelectionSettled();
  // Under a selection host, a signed-in seller whose session is not settled and coherent (loading, refreshing, failed or mismatched)
  // has no list and no selection; the routes keep to the last settled decision for this user, so setup and workspace screens are
  // not unmounted (and a create in flight not aborted) while the session is re-read; the shell's own cover and the feature hosts' session gating
  // hold the workspace screens, and the setup form is never covered by a loader. Only a session that failed gets a cover, with a retry.
  const isSessionUnsettled =
    canCheckWorkspaces && host !== null && (host.sessionId === undefined || !isSessionSettled);
  const [known, setKnown] = useState<KnownRouting | null>(null);
  const listedHasWorkspace = (workspaces.data?.length ?? 0) > 0;
  if (
    !isSessionUnsettled &&
    workspaces.data !== undefined &&
    (known === null || known.userId !== userId || known.hasWorkspace !== listedHasWorkspace)
  ) {
    setKnown({ userId, hasWorkspace: listedHasWorkspace });
  }
  const knownForUser = known?.userId === userId ? known : null;
  const hasWorkspace = isSessionUnsettled
    ? (knownForUser?.hasWorkspace ?? false)
    : listedHasWorkspace;
  const isCheckPending =
    canCheckWorkspaces &&
    (isSessionUnsettled ? knownForUser === null && !isSessionFailed : workspaces.isPending);
  const isCheckFailed =
    canCheckWorkspaces &&
    (isSessionUnsettled ? isSessionFailed : workspaces.isError && !hasWorkspace);
  const retryCheck = () => {
    if (isSessionUnsettled) onRetrySession?.();
    else void workspaces.refetch();
  };

  return (
    // One provider for the whole stack shares the list of this one query with the shell, so the workspaces are not fetched twice.
    <WorkspaceProvider
      storage={workspaceSelectionStorage}
      userId={userId}
      workspaces={workspaces.data ?? NO_WORKSPACES}
    >
      <View className="flex-1">
        <Stack
          screenOptions={{
            headerBackButtonDisplayMode: 'minimal',
            headerLargeTitle: true,
            headerShadowVisible: false,
          }}
        >
          <Stack.Protected guard={canCheckWorkspaces && !isCheckPending}>
            <Stack.Screen name="workspace/create" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Protected guard={canCheckWorkspaces && (isCheckPending || hasWorkspace)}>
            <Stack.Screen name="(workspace)" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Protected guard={access.canUseAdmin}>
            <Stack.Screen name="admin/index" options={{ title: 'Users' }} />
          </Stack.Protected>
          <Stack.Protected guard={access.canUseAuth}>
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
          </Stack.Protected>
        </Stack>
        {isCheckPending ? (
          <View className="absolute inset-0 bg-background" testID="workspace-check-loading">
            <LoadingScreen />
          </View>
        ) : null}
        {isCheckFailed ? (
          <View
            className="absolute inset-0 items-center justify-center gap-4 bg-background p-6"
            testID="workspace-check-failed"
          >
            <Text>Could not load your workspaces.</Text>
            <Button label="Retry" onPress={retryCheck} />
          </View>
        ) : null}
      </View>
    </WorkspaceProvider>
  );
}
