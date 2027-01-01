import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions, Platform } from 'react-native';
import type { PropsWithChildren, ReactElement, ReactNode } from 'react';

import { WorkspaceShell } from '../../src/shell/workspaceShell';
import { buildSelectedWorkspaceStorageKey } from '../../src/shell/utils';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
  type ShellTestWrapperOptions,
} from '../utils/shellTestProviders';

// On iOS a toast queues a VoiceOver announcement on a timer that can outlive the test environment; these tests check the toast text, so they run as Android.
const platformReplacement = jest.replaceProperty(Platform, 'OS', 'android');
afterAll(() => platformReplacement.restore());

const mockNavigate = jest.fn();
const mockReplace = jest.fn();
const mockLinkProps = jest.fn();
const mockScreenOptions = jest.fn();
let mockPathname = '/home';

// The stand-in stack renders its header slot and each screen by name, so the shell's chrome can be seen in tests.
// Each screen's options are recorded, so a test can check how the inbox screen is registered.
// The stand-in Link passes href and the link role to its child, as Expo Router's Link with asChild does, and records whether it replaces.
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  function Stack({
    children,
    screenOptions,
  }: PropsWithChildren<{ screenOptions?: { headerRight?: () => ReactNode } }>) {
    return (
      <>
        {screenOptions?.headerRight ? screenOptions.headerRight() : null}
        {children}
      </>
    );
  }
  Stack.Screen = function Screen({ name, options }: { name: string; options?: unknown }) {
    mockScreenOptions(name, options);
    return <Text>{`screen:${name}`}</Text>;
  };
  return {
    Stack,
    usePathname: () => mockPathname,
    useRouter: () => ({ navigate: mockNavigate, push: jest.fn(), replace: mockReplace }),
    Link: ({
      href,
      replace,
      children,
    }: {
      href: string;
      replace?: boolean;
      children: ReactElement<Record<string, unknown>>;
    }) => {
      mockLinkProps({ href, replace });
      return cloneElement(children, { href, role: 'link' });
    },
  };
});

// The package's own jest mock supplies zero insets without a provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

const mockAccountApiClient = {};
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockAccountApiClient,
}));

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: {
        user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' },
        session: { id: 'session-test', userId: 'user-seller-1' },
      },
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: jest.fn(),
    })),
    signOut: jest.fn(),
  },
}));

// The theme store the header's toggle reads; nothing is saved in these tests, so reads find nothing and writes are dropped.
const THEME_STORAGE = { read: () => null, write: () => undefined };

// Builds the render wrapper for the whole shell: the theme provider its header toggle reads, around the workspace providers the shell needs.
function createShellWrapper(options: ShellTestWrapperOptions) {
  const WorkspaceProviders = createShellTestWrapper(options);
  // Provides the theme and workspace contexts around the shell under test.
  return function ShellTestWrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={THEME_STORAGE}>
        <WorkspaceProviders>{children}</WorkspaceProviders>
      </ThemeModeProvider>
    );
  };
}

// Sets the window width that useIsWideLayout reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

describe('WorkspaceShell', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPathname = '/home';
  });

  afterAll(() => setWindowWidth(390));

  it('uses the global header above the sidebar on a wide screen, and no bottom nav', async () => {
    setWindowWidth(1280);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('link', { name: 'Overview' })).toBeOnTheScreen();
    expect(screen.getByTestId('shell-header')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    // Only the sidebar carries the switcher on a wide screen, so the header does not repeat it.
    expect(screen.getAllByRole('button', { name: 'Switch business: Acme' })).toHaveLength(1);
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(screen.getByText('screen:inbox')).toBeOnTheScreen();
    expect(screen.getByText('screen:orders')).toBeOnTheScreen();
    expect(screen.getByText('screen:products')).toBeOnTheScreen();
    expect(screen.getByText('screen:reports')).toBeOnTheScreen();
    expect(screen.getByText('screen:settings')).toBeOnTheScreen();
    expect(screen.getByText('screen:account-settings')).toBeOnTheScreen();
  });

  it('uses the floating bottom nav and a header business switcher on a narrow screen, with no sidebar or global header', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('button', { name: 'More' })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Inbox' })).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull();
    expect(screen.queryByTestId('shell-header')).toBeNull();
    expect(screen.getByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
  });

  it('keeps the stack mounted under a cover until the saved business has been read', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    let answerRead: (workspaceId: string | null) => void = () => undefined;
    storage.read = jest.fn(
      () =>
        new Promise<string | null>((resolve) => {
          answerRead = resolve;
        })
    );
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(screen.getByTestId('shell-cover')).toBeOnTheScreen();
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(storage.read).toHaveBeenCalledWith(buildSelectedWorkspaceStorageKey(SELLER_USER_ID));

    await act(async () => answerRead(GLOBEX_WORKSPACE.id));

    await waitFor(() => expect(screen.queryByTestId('shell-cover')).toBeNull());
    expect(screen.getByRole('button', { name: 'Switch business: Globex' })).toBeOnTheScreen();
  });

  it('marks the sidebar link of the open screen and links the others by route, replacing the screen', async () => {
    setWindowWidth(1280);
    mockPathname = '/account-settings';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    const settingsLink = await screen.findByRole('link', { name: 'Settings' });
    expect(settingsLink).toBeSelected();
    expect(settingsLink).toHaveProp('href', '/settings');
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveProp('href', '/home');
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/home', replace: true });
  });

  it('marks the Inbox tab as selected while the inbox screen is open', async () => {
    setWindowWidth(390);
    mockPathname = '/inbox';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('tab', { name: 'Inbox' })).toBeSelected();
  });

  it('keeps the Orders link selected on an order detail screen, and still links to the list by replacing', async () => {
    setWindowWidth(1280);
    mockPathname = '/orders/o-1';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    const ordersLink = await screen.findByRole('link', { name: 'Orders' });
    expect(ordersLink).toBeSelected();
    expect(ordersLink).toHaveProp('href', '/orders');
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/orders', replace: true });
    expect(screen.getByRole('link', { name: 'Overview' })).not.toBeSelected();
  });

  it('keeps the Orders tab selected on an order detail screen and replaces back to the list when it is pressed', async () => {
    setWindowWidth(390);
    mockPathname = '/orders/o-1';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('tab', { name: 'Orders' })).toBeSelected();
    expect(screen.getByRole('tab', { name: 'Inbox' })).not.toBeSelected();

    await fireEvent.press(screen.getByRole('tab', { name: 'Orders' }));

    expect(mockReplace).toHaveBeenCalledWith('/orders');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it.each(['/settings', '/members', '/business-settings', '/account-settings'])(
    'keeps the Settings link selected on the %s screen on a wide screen',
    async (path) => {
      setWindowWidth(1280);
      mockPathname = path;
      const { storage } = createMemoryStorage();
      const wrapper = createShellWrapper({
        queryClient: createTestQueryClient(),
        storage,
        workspaces: [ACME_WORKSPACE],
      });

      await render(<WorkspaceShell />, { wrapper });

      expect(await screen.findByRole('link', { name: 'Settings' })).toBeSelected();
      expect(screen.getByRole('link', { name: 'Orders' })).not.toBeSelected();
    }
  );

  it.each(['/settings', '/members', '/business-settings', '/account-settings'])(
    'selects no primary tab on the %s screen on a narrow screen, and offers Settings through More',
    async (path) => {
      setWindowWidth(390);
      mockPathname = path;
      const { storage } = createMemoryStorage();
      const wrapper = createShellWrapper({
        queryClient: createTestQueryClient(),
        storage,
        workspaces: [ACME_WORKSPACE],
      });

      await render(<WorkspaceShell />, { wrapper });

      await screen.findByRole('button', { name: 'More' });
      screen.getAllByRole('tab').forEach((tab) => expect(tab).not.toBeSelected());

      await fireEvent.press(screen.getByRole('button', { name: 'More' }));
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

      expect(mockReplace).toHaveBeenCalledWith('/settings');
    }
  );

  it('selects nothing for a path that belongs to no module', async () => {
    setWindowWidth(390);
    mockPathname = '/ordersx';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    await screen.findByRole('button', { name: 'More' });
    screen.getAllByRole('tab').forEach((tab) => expect(tab).not.toBeSelected());
  });

  it('gives the order detail, team members and business settings screens real titles instead of their route names', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByText('screen:orders/[orderId]')).toBeOnTheScreen();
    expect(mockScreenOptions).toHaveBeenCalledWith('orders/[orderId]', { title: 'Orders' });
    expect(mockScreenOptions).toHaveBeenCalledWith('members', { title: 'Team members' });
    expect(mockScreenOptions).toHaveBeenCalledWith('reports', { title: 'Reports & Analytics' });
    expect(mockScreenOptions).toHaveBeenCalledWith('settings', { title: 'Settings' });
    expect(mockScreenOptions).toHaveBeenCalledWith('account-settings', {
      title: 'Account settings',
    });
    expect(mockScreenOptions).toHaveBeenCalledWith('business-settings', {
      title: 'Business settings',
    });
  });

  it('shows the same titles and selection on a wide screen as on a narrow one', async () => {
    setWindowWidth(1280);
    mockPathname = '/orders/o-1';
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByText('screen:orders/[orderId]')).toBeOnTheScreen();
    expect(mockScreenOptions).toHaveBeenCalledWith('orders/[orderId]', { title: 'Orders' });
    expect(screen.getByRole('link', { name: 'Orders' })).toBeSelected();
  });

  it('registers the inbox screen without the stack header, because the inbox draws its own', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByText('screen:inbox')).toBeOnTheScreen();
    expect(mockScreenOptions).toHaveBeenCalledWith('inbox', { headerShown: false });
  });

  it('replaces the open screen when an Inbox tab is pressed, instead of stacking it', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    await fireEvent.press(await screen.findByRole('tab', { name: 'Inbox' }));

    expect(mockReplace).toHaveBeenCalledWith('/inbox');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows a coming-soon toast when a planned More menu row is pressed, and keeps the open screen', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Invoices & Payments' }));

    expect(await screen.findByText('Invoices & Payments is coming soon.')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('replaces the open screen when a More menu row is chosen, instead of stacking it', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(mockReplace).toHaveBeenCalledWith('/settings');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
