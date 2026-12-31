import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { Dimensions, Platform } from 'react-native';
import { createContext, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';

import * as shellUtils from '../../src/shell/utils';
import { WorkspaceShell } from '../../src/shell/workspaceShell';
import { WorkspaceProvider } from '../../src/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '../../src/shell/workspaceSelectionHost';
import { workspaceSelectionStorage } from '../../src/shell/workspaceSelectionStorage';
import { createDeferred, type Deferred } from '../utils/deferredPromise';
import {
  ACME_WORKSPACE,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  OTHER_USER_ID,
  SELLER_USER_ID,
} from '../utils/shellTestProviders';

// Toasts queue a VoiceOver announcement on iOS that can outlive the test environment, so these tests run as Android.
const platformReplacement = jest.replaceProperty(Platform, 'OS', 'android');
afterAll(() => platformReplacement.restore());

// The local secure store: a map the native adapter reads and writes through expo-secure-store, as the device keychain would.
const mockSecureValues = new Map<string, string>();
// When set, saves wait for the test to release them, so a slow keychain write can be staged.
const mockHeldWrites: { current: Deferred<void> | null } = { current: null };

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (storageKey: string) => mockSecureValues.get(storageKey) ?? null),
  setItemAsync: jest.fn(async (storageKey: string, value: string) => {
    if (mockHeldWrites.current) await mockHeldWrites.current.promise;
    mockSecureValues.set(storageKey, value);
  }),
}));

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
    usePathname: () => '/home',
    useRouter: () => ({ navigate: jest.fn(), push: jest.fn(), replace: jest.fn() }),
    Link: ({ children }: { children: ReactElement }) => children,
  };
});

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Reflect the synthetic route's current actual session rather than a fixed, incoherent mock.
const mockSessionContext = createContext({ userId: SELLER_USER_ID, sessionId: 'session-1' });
jest.mock('@/lib/authClient', () => {
  const { useContext } = jest.requireActual('react');
  return {
    authClient: {
      useSession: jest.fn(function useSession() {
        const { userId, sessionId } = useContext(mockSessionContext);
        return {
          data: {
            user: { id: userId, name: 'Asha Rao', email: 'asha@example.test' },
            session: { id: sessionId, userId },
          },
          isPending: false,
          isRefetching: false,
          error: null,
          refetch: jest.fn(),
        };
      }),
      signOut: jest.fn(),
    },
  };
});

const THEME_STORAGE = { read: () => null, write: () => undefined };
const WORKSPACES = [ACME_WORKSPACE, GLOBEX_WORKSPACE];
// The exact keys older builds write: the v1 prefix and the user id with every non-alphanumeric character escaped.
const SELLER_KEY = 'sellerdesk.selectedWorkspace.v1.user_2d_seller_2d_1';
const OTHER_KEY = 'sellerdesk.selectedWorkspace.v1.user_2d_other_2d_2';

// Sets the window width that useIsWideLayout reads: wide shows the sidebar switcher, narrow the header switcher.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

const mockFetch = jest.fn(async () => {
  throw new Error('Unexpected synthetic API request');
});
const API_CLIENT = createApiClient('http://api.test', { fetch: mockFetch });

// The whole shell under the real native storage adapter, for whichever user and session the test signs in.
function ShellFor({
  userId,
  queryClient,
  sessionId = 'session-1',
}: {
  userId: string;
  queryClient: QueryClient;
  sessionId?: string;
}) {
  return (
    <mockSessionContext.Provider value={{ userId, sessionId }}>
      <ThemeModeProvider storage={THEME_STORAGE}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={API_CLIENT}>
            <WorkspaceSelectionHostProvider client={API_CLIENT} sessionId={sessionId}>
              <WorkspaceProvider
                storage={workspaceSelectionStorage}
                userId={userId}
                workspaces={WORKSPACES}
              >
                <WorkspaceShell />
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    </mockSessionContext.Provider>
  );
}

// The selection callback the switcher handed to its menu rows most recently, the way a menu kept open would retain it.
function takeRetainedMenuCallback(
  buildMenuSpy: jest.SpiedFunction<typeof shellUtils.buildBusinessMenuItems>
) {
  const latestCall = buildMenuSpy.mock.calls.at(-1);
  if (!latestCall) throw new Error('The switcher has not built its menu yet.');
  return latestCall[0].onSelectWorkspace;
}

const LAYOUTS = [
  { name: 'wide (sidebar switcher)', width: 1280, isWide: true },
  { name: 'narrow (header switcher)', width: 390, isWide: false },
] as const;

describe.each(LAYOUTS)(
  'workspace selector, $name, over local secure storage',
  ({ width, isWide }) => {
    let queryClient: QueryClient;
    let buildMenuSpy: jest.SpiedFunction<typeof shellUtils.buildBusinessMenuItems>;

    beforeEach(() => {
      mockSecureValues.clear();
      mockHeldWrites.current = null;
      jest.clearAllMocks();
      setWindowWidth(width);
      queryClient = createTestQueryClient();
      buildMenuSpy = jest.spyOn(shellUtils, 'buildBusinessMenuItems');
    });

    afterEach(() => {
      expect(mockFetch).not.toHaveBeenCalled();
      buildMenuSpy.mockRestore();
      queryClient.clear();
    });

    afterAll(() => setWindowWidth(390));

    it('restores a choice saved by an older build exactly as written, and saves a new choice in the same form', async () => {
      mockSecureValues.set(SELLER_KEY, GLOBEX_WORKSPACE.id);
      await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);

      const switcher = await screen.findByRole('button', { name: 'Switch business: Globex' });
      // The stub Stack mounts no route masthead on narrow layouts; the wide shell itself has AccountControl.
      if (isWide)
        expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
      await fireEvent.press(switcher);
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Acme' }));

      expect(
        await screen.findByRole('button', { name: 'Switch business: Acme' })
      ).toBeOnTheScreen();
      // Only the layout under test is on screen: the sidebar links when wide, the bottom nav More button when narrow.
      expect(screen.queryByRole('link', { name: 'Overview' }) !== null).toBe(isWide);
      expect(screen.queryByRole('button', { name: 'More' }) !== null).toBe(!isWide);
      await waitFor(() => expect(mockSecureValues.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id));
      expect(SecureStore.setItemAsync).toHaveBeenCalledWith(SELLER_KEY, ACME_WORKSPACE.id);
      expect([...mockSecureValues.keys()]).toEqual([SELLER_KEY]);
    });

    it('keeps the shell covered and shows no business until the keychain has answered', async () => {
      const heldRead = createDeferred<string | null>();
      jest.mocked(SecureStore.getItemAsync).mockReturnValueOnce(heldRead.promise);
      await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);

      expect(screen.getByTestId('shell-cover')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /Switch business/ })).toBeNull();

      await act(async () => heldRead.resolve(GLOBEX_WORKSPACE.id));

      expect(
        await screen.findByRole('button', { name: 'Switch business: Globex' })
      ).toBeOnTheScreen();
    });

    it('refuses a menu callback retained by the previous user after the account changes', async () => {
      const view = await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Globex' }));
      await screen.findByRole('button', { name: 'Switch business: Globex' });
      await waitFor(() => expect(mockSecureValues.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));
      const retainedByPreviousUser = takeRetainedMenuCallback(buildMenuSpy);
      jest.mocked(SecureStore.setItemAsync).mockClear();

      await view.rerender(<ShellFor queryClient={queryClient} userId={OTHER_USER_ID} />);
      expect(
        await screen.findByRole('button', { name: 'Switch business: Acme' })
      ).toBeOnTheScreen();
      await act(async () => retainedByPreviousUser(GLOBEX_WORKSPACE.id));

      expect(screen.getByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
      expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
      expect(mockSecureValues.has(OTHER_KEY)).toBe(false);
      expect(mockSecureValues.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);
    });

    it('refuses a callback retained from the first sign-in when the same user comes back (A, B, A)', async () => {
      mockSecureValues.set(SELLER_KEY, GLOBEX_WORKSPACE.id);
      const view = await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      await screen.findByRole('button', { name: 'Switch business: Globex' });
      await fireEvent.press(screen.getByRole('button', { name: 'Switch business: Globex' }));
      await screen.findByRole('menuitem', { name: 'Acme' });
      const retainedByFirstSignIn = takeRetainedMenuCallback(buildMenuSpy);

      await view.rerender(<ShellFor queryClient={queryClient} userId={OTHER_USER_ID} />);
      await screen.findByRole('button', { name: 'Switch business: Acme' });
      await view.rerender(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      expect(
        await screen.findByRole('button', { name: 'Switch business: Globex' })
      ).toBeOnTheScreen();
      jest.mocked(SecureStore.setItemAsync).mockClear();
      await act(async () => retainedByFirstSignIn(ACME_WORKSPACE.id));

      expect(screen.getByRole('button', { name: 'Switch business: Globex' })).toBeOnTheScreen();
      expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
      expect(mockSecureValues.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);
    });

    it('refuses a menu callback retained across a same-user session replacement, and the new session’s menu still works', async () => {
      mockSecureValues.set(SELLER_KEY, GLOBEX_WORKSPACE.id);
      const view = await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Globex' }));
      await screen.findByRole('menuitem', { name: 'Acme' });
      const retainedByReplacedSession = takeRetainedMenuCallback(buildMenuSpy);
      jest.mocked(SecureStore.setItemAsync).mockClear();

      await view.rerender(
        <ShellFor queryClient={queryClient} sessionId="session-2" userId={SELLER_USER_ID} />
      );
      expect(
        await screen.findByRole('button', { name: 'Switch business: Globex' })
      ).toBeOnTheScreen();
      await act(async () => retainedByReplacedSession(ACME_WORKSPACE.id));

      expect(screen.getByRole('button', { name: 'Switch business: Globex' })).toBeOnTheScreen();
      expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
      expect(mockSecureValues.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);

      // The menu is still open on the same switcher, now wired to the new session.
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Acme' }));
      await waitFor(() => expect(mockSecureValues.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id));
    });

    it('writes nothing for a menu callback retained after the shell unmounts', async () => {
      const view = await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
      await screen.findByRole('menuitem', { name: 'Globex' });
      const retainedByUnmountedShell = takeRetainedMenuCallback(buildMenuSpy);
      jest.mocked(SecureStore.setItemAsync).mockClear();

      await view.unmount();
      await act(async () => retainedByUnmountedShell(GLOBEX_WORKSPACE.id));

      expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
      expect(mockSecureValues.has(SELLER_KEY)).toBe(false);
    });

    it('keeps the last choice when a slow keychain write for an earlier choice finishes late', async () => {
      await render(<ShellFor queryClient={queryClient} userId={SELLER_USER_ID} />);
      await screen.findByRole('button', { name: 'Switch business: Acme' });
      mockHeldWrites.current = createDeferred<void>();
      const heldWrites = mockHeldWrites.current;

      await fireEvent.press(screen.getByRole('button', { name: 'Switch business: Acme' }));
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Globex' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Globex' }));
      await fireEvent.press(await screen.findByRole('menuitem', { name: 'Acme' }));
      expect(
        await screen.findByRole('button', { name: 'Switch business: Acme' })
      ).toBeOnTheScreen();
      await act(async () => heldWrites.resolve());

      await waitFor(() => expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(mockSecureValues.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id));
      expect(jest.mocked(SecureStore.setItemAsync).mock.calls.map(([, value]) => value)).toEqual([
        GLOBEX_WORKSPACE.id,
        ACME_WORKSPACE.id,
      ]);
    });
  }
);
