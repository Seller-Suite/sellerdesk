import { Button, LoadingScreen, Text } from '@repo/ui';
import { Stack } from 'expo-router';
import { View } from 'react-native';

import type { RouteAccess } from '@/auth/types';

import { useWorkspaces } from './hooks/useWorkspaces';

export type WorkspaceStackProps = {
  access: RouteAccess;
  emailVerified: boolean;
  userId?: string;
};

// Opens account settings before verification, then sends verified sellers without a workspace to setup.
// While the workspace list loads, the workspace screens stay mounted under a loading cover, so a deep link or a
// router.replace('/home') right after sign-in is never lost; the guards then settle on setup or home.
export function WorkspaceStack({ access, emailVerified, userId }: WorkspaceStackProps) {
  const canCheckWorkspaces = access.canUseWorkspace && emailVerified;
  const workspaces = useWorkspaces({ enabled: canCheckWorkspaces, userId });
  const isCheckPending = canCheckWorkspaces && workspaces.isPending;
  const hasWorkspace = (workspaces.data?.length ?? 0) > 0;
  const isCheckFailed = canCheckWorkspaces && workspaces.isError && !hasWorkspace;

  return (
    <View className="flex-1">
      <Stack
        screenOptions={{
          headerBackButtonDisplayMode: 'minimal',
          headerLargeTitle: true,
          headerShadowVisible: false,
        }}
      >
        <Stack.Protected guard={canCheckWorkspaces && !isCheckPending && !hasWorkspace}>
          <Stack.Screen name="workspace/create" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected
          guard={access.canUseWorkspace && (!emailVerified || isCheckPending || hasWorkspace)}
        >
          <Stack.Screen name="home" options={{ title: 'Home' }} />
          <Stack.Screen name="account-settings" options={{ title: 'Account settings' }} />
        </Stack.Protected>
        <Stack.Protected guard={canCheckWorkspaces && (isCheckPending || hasWorkspace)}>
          <Stack.Screen name="index" options={{ title: 'SellerDesk' }} />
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
