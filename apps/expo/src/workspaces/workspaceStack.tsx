import { Button, LoadingScreen, Text } from '@repo/ui';
import { Stack } from 'expo-router';
import { View } from 'react-native';

import type { RouteAccess } from '@/auth/types';

import { useWorkspaces } from './hooks/useWorkspaces';

export type WorkspaceStackProps = {
  access: RouteAccess;
  userId?: string;
};

// Navigator behind the session gate: a signed-in user without a workspace must finish business setup first.
// While the workspace list loads, the workspace screens stay mounted under a loading cover, so a deep link or a
// router.replace('/home') right after sign-in is never lost; the guards then settle on setup or home.
export function WorkspaceStack({ access, userId }: WorkspaceStackProps) {
  const workspaces = useWorkspaces({ enabled: access.canUseWorkspace, userId });
  const isCheckPending = access.canUseWorkspace && workspaces.isPending;
  // A failed background refresh keeps the last known list, so only a first load that failed shows the retry cover.
  const isCheckFailed = access.canUseWorkspace && workspaces.isError && !workspaces.data;
  const hasWorkspace = (workspaces.data?.length ?? 0) > 0;

  return (
    <View className="flex-1">
      <Stack
        screenOptions={{
          headerBackButtonDisplayMode: 'minimal',
          headerLargeTitle: true,
          headerShadowVisible: false,
        }}
      >
        <Stack.Protected guard={access.canUseWorkspace && !isCheckPending && !hasWorkspace}>
          <Stack.Screen name="workspace/create" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={access.canUseWorkspace && (isCheckPending || hasWorkspace)}>
          <Stack.Screen name="home" options={{ title: 'Home' }} />
          <Stack.Screen name="index" options={{ title: 'SellerDesk' }} />
          <Stack.Screen name="account-settings" options={{ title: 'Account settings' }} />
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
  );
}
