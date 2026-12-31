import { ShellHeader } from '@/shell/shellHeader';
import type { WorkspaceListItem } from '@repo/contracts';
import { ThemeModeProvider, ToastProvider, type ThemeModeStorage } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
} from '../utils/shellTestProviders';

// Two businesses, so the compact workspace menu has more than one business row to list.
const TWO_BUSINESSES: readonly WorkspaceListItem[] = [ACME_WORKSPACE, GLOBEX_WORKSPACE];

const mockPush = jest.fn();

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

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Renders the header under the providers of the app shell: theme, toasts, the business list and the query cache.
// Returns the theme storage so a test can check what the toggle saved.
async function renderShellHeader({
  isCompact = false,
  workspaces = [ACME_WORKSPACE],
}: {
  isCompact?: boolean;
  workspaces?: readonly WorkspaceListItem[];
} = {}) {
  const { storage } = createMemoryStorage();
  const themeStorage: ThemeModeStorage = { read: () => 'light', write: jest.fn() };
  const ShellWrapper = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces,
  });

  // Wraps the header with the same provider order the app uses.
  function HeaderProviders({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={themeStorage}>
        <ToastProvider>
          <ShellWrapper>{children}</ShellWrapper>
        </ToastProvider>
      </ThemeModeProvider>
    );
  }

  await render(<ShellHeader hasSidebar={!isCompact} />, { wrapper: HeaderProviders });
  return { themeStorage };
}

// Opens the account menu from its chip, which is named after the signed-in person.
async function openAccountMenu() {
  await fireEvent.press(screen.getByRole('button', { name: 'Account: Asha Rao' }));
}

describe('ShellHeader', () => {
  beforeEach(() => jest.clearAllMocks());

  afterEach(() => jest.useRealTimers());

  it.each([
    { label: 'wide', isCompact: false },
    { label: 'compact', isCompact: true },
  ])('shows the header controls on the $label layout', async ({ isCompact }) => {
    await renderShellHeader({ isCompact });

    expect(screen.getByTestId('shell-header')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.getByTestId('theme-toggle')).toBeOnTheScreen();
  });

  it('shows the SellerSet wordmark', async () => {
    await renderShellHeader();

    expect(screen.getByText('SellerSet')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Switch business/ })).toBeNull();
  });

  it('orders desktop controls by notification, theme and avatar', async () => {
    await renderShellHeader();

    expect(screen.queryByText('Asha Rao')).toBeNull();
    const controls = screen.getAllByRole('button');
    expect(controls[0]).toHaveAccessibleName('Notifications');
    expect(controls[1]).toHaveAccessibleName('Switch to dark theme');
    expect(controls[2]).toHaveAccessibleName('Account: Asha Rao');
  });

  it('shows the avatar alone on the compact masthead, without the name', async () => {
    await renderShellHeader({ isCompact: true });

    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.getByRole('image', { name: 'Asha Rao' })).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('says that notifications are coming soon when the bell is pressed', async () => {
    // The toast queues a VoiceOver announcement on iOS with a fallback timer that outlives the test, so fake timers keep it from firing late.
    jest.useFakeTimers();
    await renderShellHeader();

    await fireEvent.press(screen.getByRole('button', { name: 'Notifications' }));

    expect(await screen.findByText('Notifications are coming soon.')).toBeOnTheScreen();
  });

  it('saves the switched theme when the header toggle is pressed', async () => {
    const { themeStorage } = await renderShellHeader();
    await screen.findByRole('button', { name: 'Switch to dark theme' });

    await fireEvent.press(screen.getByTestId('theme-toggle'));

    expect(themeStorage.write).toHaveBeenCalledWith('dark');
    expect(await screen.findByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
  });

  it('lists only Sign out in the account menu on wide screens, where the sidebar holds the business switcher', async () => {
    await renderShellHeader();

    await openAccountMenu();
    const items = await screen.findAllByRole('menuitem');

    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAccessibleName('Sign out');
  });

  it('lists workspace actions separately from sign out on compact screens', async () => {
    await renderShellHeader({ isCompact: true, workspaces: TWO_BUSINESSES });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
    // The business rows appear once the saved business has been read, so wait for the first one.
    await screen.findByRole('menuitem', { name: 'Acme' });
    const items = screen.getAllByRole('menuitem');

    expect(items).toHaveLength(3);
    expect(items[0]).toHaveAccessibleName('Acme');
    expect(items[1]).toHaveAccessibleName('Globex');
    expect(items[2]).toHaveAccessibleName('Create business');
    expect(screen.queryByText('Sign out')).toBeNull();
  });

  it('opens the create business route from the compact workspace menu', async () => {
    await renderShellHeader({ isCompact: true, workspaces: TWO_BUSINESSES });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Create business' }));

    expect(mockPush).toHaveBeenCalledWith('/workspace/create');
  });
});
