import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import type { PropsWithChildren, ReactNode } from 'react';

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
let mockPathname = '/home';

// The stand-in stack renders its header slot and each screen by name, so the shell's chrome can be seen in tests.
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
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
    useRouter: () => ({ navigate: mockNavigate, push: jest.fn(), replace: jest.fn() }),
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
    expect(screen.queryByRole('tab', { name: 'More' })).toBeNull();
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

    expect(await screen.findByRole('tab', { name: 'More' })).toBeOnTheScreen();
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

  it('marks the sidebar link of the open screen and navigates through the router', async () => {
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
    await fireEvent.press(screen.getByRole('link', { name: 'Overview' }));
    expect(mockNavigate).toHaveBeenCalledWith('/home');
  });
});
