import { useIsWideLayout } from '@repo/ui';
import { Stack, usePathname, useRouter, type Href } from 'expo-router';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SHELL_MODULES } from './constants';
import { ShellBottomNav } from './shellBottomNav';
import { ShellCover } from './shellCover';
import { ShellSidebar } from './shellSidebar';
import { shellStrings } from './strings';
import { useHasMounted } from './hooks/useHasMounted';
import { resolveActiveModuleKey } from './utils';
import { WorkspaceSwitcher } from './workspaceSwitcher';
import { useWorkspaceContext } from './workspaceContext';

// Mobile header button that names the current business and switches it.
function renderHeaderSwitcher() {
  return <WorkspaceSwitcher />;
}

// Shell for the signed-in workspace screens: the sidebar on wide screens or the floating bottom nav on narrow ones, around one stack.
// The stack always stays mounted; only the chrome waits for the layout and the selected business, under a neutral cover.
export function WorkspaceShell() {
  const { isSelectionReady } = useWorkspaceContext();
  const isWide = useIsWideLayout();
  const hasMounted = useHasMounted();
  const pathname = usePathname();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  // The layout is chosen only after mount, so static rendering never builds the wrong tree.
  const showSidebar = hasMounted && isWide;
  const showBottomNav = hasMounted && !isWide;
  const isShellReady = hasMounted && isSelectionReady;
  const activeModuleKey = resolveActiveModuleKey(SHELL_MODULES, pathname);

  // Navigates to a built module's route; tabs and menu rows replace the previous screen instead of stacking it.
  function navigateTo(href: Href) {
    router.navigate(href);
  }

  return (
    <View className={showSidebar ? 'flex-1 flex-row' : 'flex-1'}>
      {showSidebar ? (
        <ShellSidebar activeModuleKey={activeModuleKey} onNavigate={navigateTo} />
      ) : null}
      <View className="min-h-0 min-w-0 flex-1">
        <Stack
          screenOptions={{
            headerBackButtonDisplayMode: 'minimal',
            headerLargeTitle: true,
            headerShadowVisible: false,
            headerRight: showBottomNav ? renderHeaderSwitcher : undefined,
          }}
        >
          <Stack.Screen name="home" options={{ title: shellStrings.overviewScreenTitle }} />
          <Stack.Screen
            name="account-settings"
            options={{ title: shellStrings.accountSettingsScreenTitle }}
          />
          <Stack.Screen name="index" options={{ title: shellStrings.indexScreenTitle }} />
        </Stack>
      </View>
      {showBottomNav ? (
        <ShellBottomNav
          activeModuleKey={activeModuleKey}
          bottomInset={bottom}
          onNavigate={navigateTo}
        />
      ) : null}
      {isShellReady ? null : <ShellCover />}
    </View>
  );
}
