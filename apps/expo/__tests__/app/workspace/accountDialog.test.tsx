import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';

import CreateWorkspaceRoute from '@/app/workspace/create';
import { authClient } from '@/lib/authClient';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { ONBOARDING_HEADER_COPY } from '@/workspaces/constants';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), navigate: jest.fn() }),
}));

jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn(), signOut: jest.fn(), getSession: jest.fn() },
}));

const NARROW_WIDTH = 390;
const WIDE_WIDTH = 1280;

// A sign-out flight lives per transport and session, so every test signs in as a seller and session no other test used.
let sequence = 0;
let current = { userId: '', sessionId: '' };

type SessionState = { isPending?: boolean; isRefetching?: boolean; error?: Error | null };

/** Signs the route in as a seller with a name and email, in the loading state the test describes. */
function signInAs(userId: string, sessionId: string, name: string, state: SessionState = {}) {
  current = { userId, sessionId };
  jest.mocked(authClient.useSession).mockReturnValue({
    data: {
      user: { id: userId, name, email: `${userId}@example.test` },
      session: { id: sessionId, userId },
    },
    isPending: false,
    isRefetching: false,
    error: null,
    refetch: jest.fn().mockResolvedValue(undefined),
    ...state,
  } as unknown as ReturnType<typeof authClient.useSession>);
}

/** Sets the window width that useWindowDimensions reports. Jest does not lay out real CSS, so this proves the flow, not the rendered layout. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Renders the real route, onboarding screen and shared sign-out guard against a synthetic auth client. */
async function renderRoute() {
  const client = createApiClient('http://api.test', { fetch: jest.fn() });
  const storage = { read: jest.fn(async () => null), write: jest.fn(async () => undefined) };
  const themeStorage = { read: async () => null, write: async () => undefined };
  const queryClient = new QueryClient();
  const tree = () => (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <WorkspaceProvider storage={storage} userId={current.userId} workspaces={[]}>
            <CreateWorkspaceRoute />
          </WorkspaceProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  // The real root authority over the same synthetic session, so the shared guard dispatches exactly as it does in the app.
  const proof = createRootSessionProofFixture(() => authClient.useSession());
  const rendered = await render(tree(), { wrapper: proof.Wrapper });
  return {
    ...rendered,
    queryClient,
    rerenderRoute: async () => {
      proof.notify();
      await rendered.rerender(tree());
    },
  };
}

/** Opens the account dialog from the header account button. */
async function openAccountDialog() {
  await fireEvent.press(screen.getByRole('button', { name: 'Account' }));
}

describe('onboarding account dialog, route to shared sign-out', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sequence += 1;
    signInAs(`seller-${sequence}`, `session-${sequence}`, 'Asha Rao');
    setWindowWidth(NARROW_WIDTH);
  });

  afterAll(() => setWindowWidth(NARROW_WIDTH));

  it.each([
    ['a 390px window', NARROW_WIDTH],
    ['a 1280px window', WIDE_WIDTH],
  ])('names the proven account on %s', async (_label, width) => {
    setWindowWidth(width);
    await renderRoute();

    await openAccountDialog();

    expect(
      screen.getByText(`Signed in as Asha Rao (seller-${sequence}@example.test)`)
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
  });

  it('does not name or sign out an account while the session is not settled', async () => {
    signInAs(`seller-${sequence}`, `session-${sequence}`, 'Asha Rao', { isRefetching: true });
    await renderRoute();

    await openAccountDialog();

    expect(screen.queryByText(/Signed in as/)).not.toBeOnTheScreen();
    expect(screen.getByText(ONBOARDING_HEADER_COPY.accountUnconfirmed)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDisabled();
    expect(authClient.signOut).not.toHaveBeenCalled();
  });

  it('never replays an uncertain sign-out: it checks the session, and a live session gets an explicit message', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({
      data: null,
      error: { status: 500 },
    } as never);
    jest.mocked(authClient.getSession).mockResolvedValue({
      data: {
        user: { id: current.userId },
        session: { id: current.sessionId, userId: current.userId },
      },
    } as never);
    const { queryClient } = await renderRoute();
    const clearSpy = jest.spyOn(queryClient, 'clear');
    await openAccountDialog();

    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText(ONBOARDING_HEADER_COPY.signOutUnknown)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Check sign-out status' }));

    expect(await screen.findByText(ONBOARDING_HEADER_COPY.signOutFailed)).toBeOnTheScreen();
    expect(authClient.signOut).toHaveBeenCalledTimes(1);
    expect(authClient.getSession).toHaveBeenCalledWith({ query: { disableCookieCache: true } });
    expect(clearSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
  });

  it('clears private queries only once a check proves the seller is signed out', async () => {
    jest.mocked(authClient.signOut).mockRejectedValue(new TypeError('network'));
    jest.mocked(authClient.getSession).mockResolvedValue({ data: null } as never);
    const { queryClient } = await renderRoute();
    const clearSpy = jest.spyOn(queryClient, 'clear');
    await openAccountDialog();

    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText(ONBOARDING_HEADER_COPY.signOutUnknown);
    expect(clearSpy).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Check sign-out status' }));

    await waitFor(() => expect(clearSpy).toHaveBeenCalledTimes(1));
    expect(authClient.signOut).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog and names the new account when the signed-in seller changes', async () => {
    const { rerenderRoute } = await renderRoute();
    await openAccountDialog();
    expect(screen.getByText(/Signed in as Asha Rao/)).toBeOnTheScreen();

    signInAs(`other-${sequence}`, `other-session-${sequence}`, 'Bina Shah');
    await act(async () => {
      await rerenderRoute();
    });

    expect(screen.queryByTestId('account-dialog')).not.toBeOnTheScreen();
    expect(screen.queryByText(/Asha Rao/)).not.toBeOnTheScreen();
    await openAccountDialog();
    expect(
      screen.getByText(`Signed in as Bina Shah (other-${sequence}@example.test)`)
    ).toBeOnTheScreen();
  });
});
