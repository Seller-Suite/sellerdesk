import { Button, LoadingScreen, Text } from '@repo/ui';
import { Stack } from 'expo-router';
import { View } from 'react-native';

import type { RouteAccess } from '@/auth/types';
import { NO_WORKSPACES } from '@/shell/constants';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { workspaceSelectionStorage } from '@/shell/workspaceSelectionStorage';

import { useWorkspaces } from './hooks/useWorkspaces';

export type WorkspaceStackProps = {
  access: RouteAccess;
  userId?: string;
};

// Sends every signed-in seller without a workspace to setup; email verification is not required, so a social sign-in with an unverified email is not held back.
// Setup stays open once a workspace exists, so the switcher's Create business entry can reach it; the (workspace) group opens for a seller with a workspace.
// While the workspace list loads, the workspace screens stay mounted under a loading cover, so a deep link or a
// router.replace('/inbox') right after sign-in is never lost; the guards then settle on setup or the inbox.
export function WorkspaceStack({ access, userId }: WorkspaceStackProps) {
  const canCheckWorkspaces = access.canUseWorkspace;
  const workspaces = useWorkspaces({ enabled: canCheckWorkspaces, userId });
  const isCheckPending = canCheckWorkspaces && workspaces.isPending;
  const hasWorkspace = (workspaces.data?.length ?? 0) > 0;
  const isCheckFailed = canCheckWorkspaces && workspaces.isError && !hasWorkspace;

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
            <Button label="Retry" onPress={() => workspaces.refetch()} />
          </View>
        ) : null}
      </View>
    </WorkspaceProvider>
  );
}
