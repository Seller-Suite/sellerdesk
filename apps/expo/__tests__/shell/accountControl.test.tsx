import { authClient } from '@/lib/authClient';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import type { PropsWithChildren } from 'react';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';

import { modalPropsAround } from '../utils/fakeBrowser';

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
let mockSessionNumber = 0;
const mockSessionState = {
  userId: 'user-seller-1',
  isPending: false,
  isRefetching: false,
  error: null as unknown,
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: jest.fn() }),
}));

const mockAccountApiClient = {};
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockAccountApiClient,
}));

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: {
        user: { id: mockSessionState.userId, name: 'Asha Rao', email: 'asha@example.test' },
        session: { id: 'session-test-' + mockSessionNumber, userId: mockSessionState.userId },
      },
      isPending: mockSessionState.isPending,
      isRefetching: mockSessionState.isRefetching,
      error: mockSessionState.error,
      refetch: jest.fn(),
    })),
    signOut: jest.fn(),
    getSession: jest.fn(),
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
  const Shell = createShellTestWrapper({ queryClient, storage, workspaces });
  const fixture = createRootSessionProofFixture(() =>
    jest.mocked(authClient.useSession).getMockImplementation()?.()
  );
  function wrapper({ children }: PropsWithChildren) {
    return (
      <fixture.Wrapper>
        <Shell>{children}</Shell>
      </fixture.Wrapper>
    );
  }
  const rendered = await render(<AccountControl {...props} />, { wrapper });
  return { queryClient, storage, rendered, notify: fixture.notify };
}

describe('AccountControl', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSessionNumber += 1;
    Object.assign(mockSessionState, {
      userId: 'user-seller-1',
      isPending: false,
      isRefetching: false,
      error: null,
    });
  });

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
      'Sign-out outcome is unknown. Check sign-out status before trying again.'
    );
    expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toEqual({ unread: 3 });
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    expect(screen.queryByRole('menuitem', { name: 'Sign out' })).toBeNull();
    jest.mocked(authClient.getSession).mockResolvedValue({ data: null, error: null });
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Check sign-out status' }));
    await waitFor(() =>
      expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toBeUndefined()
    );
    expect(authClient.signOut).toHaveBeenCalledTimes(1);
    expect(authClient.getSession).toHaveBeenCalledWith({ query: { disableCookieCache: true } });
  });

  it('a late acknowledgment after a replacement session does not clear the new cache', async () => {
    let finish!: (result: { data: { success: boolean }; error: null }) => void;
    jest.mocked(authClient.signOut).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { rendered, queryClient } = await renderAccountControl();
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Sign out' }));
    mockSessionNumber += 1;
    mockSessionState.userId = 'other-seller';
    await rendered.rerender(<AccountControl />);
    queryClient.setQueryData(['private-new-account'], { count: 7 });
    await act(async () => finish({ data: { success: true }, error: null }));
    expect(queryClient.getQueryData(['private-new-account'])).toEqual({ count: 7 });
  });

  it('a kept action from the closed menu does not sign out after reopening or A to B to A', async () => {
    const { rendered } = await renderAccountControl();
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    const click = screen.getByRole('menuitem', { name: 'Sign out' }).props.onClick as (
      event: object
    ) => void;
    const oldSignOut = () =>
      click({ preventDefault: jest.fn(), stopPropagation: jest.fn(), nativeEvent: {} });
    const oldClose = modalPropsAround(screen.getByLabelText('Account'))
      .onRequestClose as () => void;
    await act(async () => oldClose());
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await act(async () => oldSignOut());
    expect(authClient.signOut).not.toHaveBeenCalled();
    const firstSession = mockSessionNumber;
    mockSessionNumber += 1;
    mockSessionState.userId = 'other-seller';
    await rendered.rerender(<AccountControl />);
    mockSessionNumber = firstSession;
    mockSessionState.userId = 'user-seller-1';
    await rendered.rerender(<AccountControl />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await act(async () => {
      oldSignOut();
      oldClose();
    });
    expect(authClient.signOut).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it('refuses a retained menu SDK dispatch after direct atom replacement and same-act ABA', async () => {
    const { notify } = await renderAccountControl();
    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    const click = screen.getByRole('menuitem', { name: 'Sign out' }).props.onClick as (
      event: object
    ) => void;
    const event = { preventDefault: jest.fn(), stopPropagation: jest.fn(), nativeEvent: {} };
    const original = mockSessionNumber;
    await act(async () => {
      mockSessionNumber += 1;
      mockSessionState.userId = 'other-seller';
      notify();
      click(event);
      mockSessionNumber = original;
      mockSessionState.userId = 'user-seller-1';
      notify();
      click(event);
    });
    expect(authClient.signOut).not.toHaveBeenCalled();
  });

  it('does not offer an actionable account menu while the session is refetching', async () => {
    const { rendered } = await renderAccountControl();
    mockSessionState.isRefetching = true;
    await rendered.rerender(<AccountControl />);
    expect(screen.queryByRole('button', { name: 'Account: Asha Rao' })).toBeNull();
    expect(authClient.signOut).not.toHaveBeenCalled();
  });
});
