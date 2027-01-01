import { ToastProvider, useIsWideLayout } from '@repo/ui';
import { Stack, usePathname, useRouter, type Href } from 'expo-router';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { channelConnectionStrings } from '@/channelConnection/strings';
import { BUSINESS_SETTINGS_STRINGS } from '@/settings/constants';
import { MEMBERS_COPY } from '@/workspaceMembers/constants';

import { SHELL_BOTTOM_NAV_CLEARANCE, SHELL_MODULES } from './constants';
import { ShellBottomNav } from './shellBottomNav';
import { ShellCover } from './shellCover';
import { ShellHeader } from './shellHeader';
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

// Shell for the signed-in workspace screens: the global header and sidebar on wide screens or the floating bottom nav on narrow ones, around one stack.
// It also hosts the toasts, lifted above the bottom nav on narrow screens so a message never covers it.
// The stack always stays mounted; only the chrome waits for the layout and the selected business, under a neutral cover.
export function WorkspaceShell() {
  const { isSelectionReady } = useWorkspaceContext();
  const isWide = useIsWideLayout();
  const hasMounted = useHasMounted();
  const pathname = usePathname();
  const router = useRouter();
  const { bottom, top } = useSafeAreaInsets();
  // The layout is chosen only after mount, so static rendering never builds the wrong tree.
  const showSidebar = hasMounted && isWide;
  const showBottomNav = hasMounted && !isWide;
  const isShellReady = hasMounted && isSelectionReady;
  const activeModuleKey = resolveActiveModuleKey(SHELL_MODULES, pathname);

  // Replaces the open screen with a built module's route, so the shell's tabs and menu rows never stack screens.
  function navigateTo(href: Href) {
    router.replace(href);
  }

  return (
    <ToastProvider bottomOffset={showBottomNav ? bottom + SHELL_BOTTOM_NAV_CLEARANCE : 0}>
      <View className="flex-1">
        {showSidebar ? (
          <View style={{ paddingTop: top }}>
            <ShellHeader hasSidebar={showSidebar} />
          </View>
        ) : null}
        <View className={showSidebar ? 'min-h-0 flex-1 flex-row' : 'min-h-0 flex-1'}>
          {showSidebar ? <ShellSidebar activeModuleKey={activeModuleKey} /> : null}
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
              <Stack.Screen name="inbox" options={{ headerShown: false }} />
              <Stack.Screen name="orders" options={{ title: shellStrings.navOrders }} />
              <Stack.Screen name="orders/[orderId]" options={{ title: shellStrings.navOrders }} />
              <Stack.Screen name="products" options={{ title: shellStrings.navProducts }} />
              <Stack.Screen name="inventory" options={{ title: shellStrings.navInventory }} />
              <Stack.Screen name="customers" options={{ title: shellStrings.navCustomers }} />
              <Stack.Screen name="reports" options={{ title: shellStrings.navReports }} />
              <Stack.Screen name="settings" options={{ title: shellStrings.navSettings }} />
              <Stack.Screen
                name="account-settings"
                options={{ title: shellStrings.accountSettingsScreenTitle }}
              />
              <Stack.Screen name="members" options={{ title: MEMBERS_COPY.title }} />
              <Stack.Screen name="channels" options={{ title: channelConnectionStrings.title }} />
              <Stack.Screen
                name="business-settings"
                options={{ title: BUSINESS_SETTINGS_STRINGS.title }}
              />
              <Stack.Screen name="index" options={{ title: shellStrings.indexScreenTitle }} />
            </Stack>
          </View>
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
    </ToastProvider>
  );
}
