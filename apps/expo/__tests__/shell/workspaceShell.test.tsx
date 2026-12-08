import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import type { PropsWithChildren, ReactElement, ReactNode } from 'react';

import { WorkspaceShell } from '../../src/shell/workspaceShell';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
} from '../utils/shellTestProviders';
import { buildSelectedWorkspaceStorageKey } from '../../src/shell/utils';

const mockNavigate = jest.fn();
const mockReplace = jest.fn();
const mockLinkProps = jest.fn();
let mockPathname = '/home';

// The stand-in stack renders its header slot and each screen by name, so the shell's chrome can be seen in tests.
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
  Stack.Screen = function Screen({ name }: { name: string }) {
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

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: { user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' } },
    })),
    signOut: jest.fn(),
  },
}));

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

  it('uses the sidebar on a wide screen and no bottom nav', async () => {
    setWindowWidth(1280);
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('link', { name: 'Overview' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    // Only the sidebar carries the switcher on a wide screen, so the header does not repeat it.
    expect(screen.getAllByRole('button', { name: 'Switch business: Acme' })).toHaveLength(1);
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(screen.getByText('screen:account-settings')).toBeOnTheScreen();
  });

  it('uses the floating bottom nav and a header business switcher on a narrow screen, with no sidebar', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('button', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull();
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
    const wrapper = createShellTestWrapper({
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
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    expect(await screen.findByRole('link', { name: 'Settings' })).toBeSelected();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveProp('href', '/home');
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/home', replace: true });
  });

  it('replaces the open screen when a More menu row is chosen, instead of stacking it', async () => {
    setWindowWidth(390);
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceShell />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(mockReplace).toHaveBeenCalledWith('/account-settings');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
