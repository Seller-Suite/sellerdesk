import { authClient } from '@/lib/authClient';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { AccountControl, type AccountControlProps } from '../../src/shell/accountControl';
import { buildSelectedWorkspaceStorageKey } from '../../src/shell/utils';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
} from '../utils/shellTestProviders';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: { user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' } },
    })),
    signOut: jest.fn(),
  },
}));

// The element type that the screen's role queries return.
type RenderedElement = ReturnType<typeof screen.getAllByRole>[number];

// Reads the accessibility label of a rendered element, so a test can compare the order of the menu rows.
function readAccessibilityLabel(element: RenderedElement): string | undefined {
  const label: unknown = element.props.accessibilityLabel;
  return typeof label === 'string' ? label : undefined;
}

// Renders the control inside the workspace provider it reads, with the given businesses; returns the cache and the saved selection for checks.
async function renderAccountControl(
  props: AccountControlProps = {},
  workspaces = [ACME_WORKSPACE]
) {
  const queryClient = createTestQueryClient();
  const { storage } = createMemoryStorage();
  const wrapper = createShellTestWrapper({ queryClient, storage, workspaces });
  await render(<AccountControl {...props} />, { wrapper });
  return { queryClient, storage };
}

describe('AccountControl', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the signed-in person’s name beside the avatar, without the email', async () => {
    await renderAccountControl();

    expect(await screen.findByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.queryByText('asha@example.test')).toBeNull();
  });

  it('shows only the avatar when compact, and keeps the name for screen readers', async () => {
    await renderAccountControl({ isCompact: true });

    expect(await screen.findByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('lists only Sign out in its menu when no business switcher is included', async () => {
    await renderAccountControl();

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));

    const menuLabels = (await screen.findAllByRole('menuitem')).map(readAccessibilityLabel);
    expect(menuLabels).toEqual(['Sign out']);
  });

  it('lists the businesses and Create business above Sign out when the business switcher is included', async () => {
    await renderAccountControl({ includeBusinessSwitcher: true }, [
      ACME_WORKSPACE,
      GLOBEX_WORKSPACE,
    ]);

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));

    const menuLabels = (await screen.findAllByRole('menuitem')).map(readAccessibilityLabel);
    expect(menuLabels).toEqual(['Acme', 'Globex', 'Create business', 'Sign out']);
  });

  it('switches business from the account menu and remembers it', async () => {
    const { storage } = await renderAccountControl({ includeBusinessSwitcher: true }, [
      ACME_WORKSPACE,
      GLOBEX_WORKSPACE,
    ]);

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Globex' }));

    await waitFor(() =>
      expect(storage.write).toHaveBeenCalledWith(
        buildSelectedWorkspaceStorageKey(SELLER_USER_ID),
        GLOBEX_WORKSPACE.id
      )
    );
  });

  it('opens business setup from Create business in the account menu', async () => {
    await renderAccountControl({ includeBusinessSwitcher: true });

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Create business' }));

    expect(mockPush).toHaveBeenCalledWith('/workspace/create');
  });

  it('signs out from its menu and clears the cached data of the person who left', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({ data: { success: true }, error: null });
    const { queryClient } = await renderAccountControl();
    queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 3 });

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => expect(authClient.signOut).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toBeUndefined()
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the cache and says so when the sign out is refused', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({
      data: null,
      error: { status: 500, statusText: 'Internal Server Error', message: 'Failed' },
    });
    const { queryClient } = await renderAccountControl();
    queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 3 });

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign out. Please try again.'
    );
    expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toEqual({ unread: 3 });
  });
});
