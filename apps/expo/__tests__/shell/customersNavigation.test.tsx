import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions, Platform } from 'react-native';
import type { PropsWithChildren, ReactElement, ReactNode } from 'react';

import CustomersRoute from '@/app/(workspace)/customers';

import { WorkspaceShell } from '../../src/shell/workspaceShell';
import { buildSelectedWorkspaceStorageKey } from '../../src/shell/utils';
import { TEST_CUSTOMER_ID, TEST_DETAIL, TEST_LIST_PAGE } from '../utils/customerFixtures';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
} from '../utils/shellTestProviders';

// Toasts queue a VoiceOver announcement on iOS that can outlive the test, so these tests run as Android; widths are exercised, the web platform is not.
const platformReplacement = jest.replaceProperty(Platform, 'OS', 'android');
afterAll(() => platformReplacement.restore());

const mockNavigate = jest.fn();
const mockReplace = jest.fn();
const mockList = jest.fn();
const mockDetail = jest.fn();
const mockApiClient = { synthetic: 1 };
let mockPathname = '/customers';
let mockSessionUserId: string | undefined;

// The stand-in stack mounts the actual Customers route only while the URL is /customers, as Expo Router would for a deep link.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  function Stack({ children }: PropsWithChildren<{ screenOptions?: unknown }>) {
    const Route = mockCustomersRouteRef.current;
    return (
      <>
        {mockPathname === '/customers' && Route ? <Route /> : null}
        {children}
      </>
    );
  }
  Stack.Screen = function Screen() {
    return null;
  };
  return {
    Stack,
    usePathname: () => mockPathname,
    useFocusEffect: (effect: () => void | (() => void)) =>
      jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
    useRouter: () => ({ navigate: mockNavigate, push: jest.fn(), replace: mockReplace }),
    Link: ({
      href,
      children,
    }: {
      href: string;
      replace?: boolean;
      children: ReactElement<Record<string, unknown>>;
    }) => cloneElement(children, { href, role: 'link' }),
  };
});

// Holds the route under test where the hoisted router mock can read it.
const mockCustomersRouteRef: { current: (() => ReactNode) | null } = { current: null };

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// The session is synthetic; the shell reads the display user and the route reads the coherent user, session and id.
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: false,
      isRefetching: false,
      error: undefined,
      data: {
        user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' },
        session: { id: 'session-test-1', userId: mockSessionUserId },
      },
    }),
    signOut: jest.fn(),
  },
}));

jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockApiClient,
  listCustomerDirectory: (...args: unknown[]) => mockList(...args),
  getCustomerDirectoryDetail: (...args: unknown[]) => mockDetail(...args),
}));

const THEME_STORAGE = { read: () => null, write: () => undefined };
const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const REFUSAL = 'You do not have access to customers in this workspace.';
const READ_ONLY_CONTROL_NAMES = [/add customer/i, /new customer/i, /edit/i, /delete/i, /erase/i];

// Sets the window width that useIsWideLayout reads.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Renders the actual shell with the actual Customers route inside it, for the given businesses and saved selection.
async function renderShellAtCustomers(
  workspaces: Parameters<typeof createShellTestWrapper>[0]['workspaces'],
  initialValues: Record<string, string> = {}
) {
  const { storage } = createMemoryStorage(initialValues);
  const WorkspaceProviders = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces,
  });
  // Provides the theme and workspace contexts around the shell, as the workspace layout does.
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={THEME_STORAGE}>
        <WorkspaceProviders>{children}</WorkspaceProviders>
      </ThemeModeProvider>
    );
  }
  await render(<WorkspaceShell />, { wrapper: Wrapper });
}

mockCustomersRouteRef.current = CustomersRoute;

beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = '/customers';
  mockSessionUserId = SELLER_USER_ID;
  mockList.mockReset().mockResolvedValue(TEST_LIST_PAGE);
  mockDetail.mockReset().mockResolvedValue(TEST_DETAIL);
});

afterAll(() => setWindowWidth(390));

describe('Customers navigation on a wide screen', () => {
  beforeEach(() => setWindowWidth(1280));

  it('links the sidebar Customers row to /customers and marks it selected on a direct deep link', async () => {
    await renderShellAtCustomers([ACME_WORKSPACE]);

    const customersLink = await screen.findByRole('link', { name: 'Customers' });
    expect(customersLink).toHaveProp('href', '/customers');
    expect(customersLink).toBeSelected();
    expect(screen.getByRole('link', { name: 'Overview' })).not.toBeSelected();
    expect(screen.queryByText('Customers is coming soon.')).toBeNull();
  });

  it('reads the directory for the active workspace only, read-only, with no write controls', async () => {
    await renderShellAtCustomers([ACME_WORKSPACE]);

    expect(await screen.findByRole('button', FIRST_ROW)).toBeOnTheScreen();
    expect(mockList).toHaveBeenCalledWith(
      mockApiClient,
      ACME_WORKSPACE.id,
      {},
      expect.objectContaining({ signal: expect.anything() })
    );
    await fireEvent.press(screen.getByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText('Total orders: 2')).toBeOnTheScreen();
    expect(mockDetail).toHaveBeenCalledWith(
      mockApiClient,
      ACME_WORKSPACE.id,
      TEST_CUSTOMER_ID,
      expect.objectContaining({ signal: expect.anything() })
    );
    for (const controlName of READ_ONLY_CONTROL_NAMES) {
      expect(screen.queryByRole('button', { name: controlName })).toBeNull();
    }
  });

  it('keeps the link visible but shows a refusal, reads nothing and leaks no rows without the permission', async () => {
    await renderShellAtCustomers([{ ...ACME_WORKSPACE, permissions: ['orders.read'] }]);

    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.getByRole('link', { name: 'Customers' })).toBeSelected();
    expect(screen.queryByText(/TEST-ONLY/)).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('shows a server refusal without leaking its detail', async () => {
    mockList.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked detail'));

    await renderShellAtCustomers([ACME_WORKSPACE]);

    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
  });

  it('reads the saved selected business, not the first listed one', async () => {
    await renderShellAtCustomers([ACME_WORKSPACE, GLOBEX_WORKSPACE], {
      [buildSelectedWorkspaceStorageKey(SELLER_USER_ID)]: GLOBEX_WORKSPACE.id,
    });

    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(
      mockList.mock.calls.every(([, workspaceId]) => workspaceId === GLOBEX_WORKSPACE.id)
    ).toBe(true);
    expect(mockList).not.toHaveBeenCalledWith(
      expect.anything(),
      ACME_WORKSPACE.id,
      expect.anything(),
      expect.anything()
    );
  });

  it('reads nothing when the session user and session record disagree', async () => {
    mockSessionUserId = 'user-other-2';

    await renderShellAtCustomers([ACME_WORKSPACE]);

    expect(await screen.findByRole('link', { name: 'Customers' })).toBeSelected();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe.each([
  ['phone-width', 390],
  ['tablet-width', 768],
])('Customers navigation on a %s screen', (_label, width) => {
  beforeEach(() => setWindowWidth(width));

  it('selects the Customers tab on a direct deep link, without a sidebar', async () => {
    await renderShellAtCustomers([ACME_WORKSPACE]);

    expect(await screen.findByRole('tab', { name: 'Customers' })).toBeSelected();
    expect(screen.getByRole('tab', { name: 'Inbox' })).not.toBeSelected();
    expect(screen.queryByRole('link', { name: 'Customers' })).toBeNull();
    expect(await screen.findByRole('button', FIRST_ROW)).toBeOnTheScreen();
  });

  it('replaces the open screen with /customers when the tab is pressed, and shows no coming-soon toast', async () => {
    mockPathname = '/inbox';
    await renderShellAtCustomers([ACME_WORKSPACE]);

    await fireEvent.press(await screen.findByRole('tab', { name: 'Customers' }));

    expect(mockReplace).toHaveBeenCalledWith('/customers');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText('Customers is coming soon.')).toBeNull();
  });

  it('refuses without the permission and reads nothing', async () => {
    await renderShellAtCustomers([{ ...ACME_WORKSPACE, permissions: ['orders.read'] }]);

    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('the directory is not mounted away from /customers', () => {
  it('reads nothing while another module is open', async () => {
    setWindowWidth(1280);
    mockPathname = '/orders';

    await renderShellAtCustomers([ACME_WORKSPACE]);

    expect(await screen.findByRole('link', { name: 'Orders' })).toBeSelected();
    expect(screen.getByRole('link', { name: 'Customers' })).not.toBeSelected();
    expect(mockList).not.toHaveBeenCalled();
  });
});
