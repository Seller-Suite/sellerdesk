import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import type { RouteAccess } from '@/auth/types';
import { WorkspaceStack } from '@/workspaces/workspaceStack';

// A stand-in navigator that renders only the screens whose guard is open, so the tests can see which routes are reachable.
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  function Stack({ children }: PropsWithChildren) {
    return <>{children}</>;
  }
  Stack.Protected = function Protected({ children, guard }: PropsWithChildren<{ guard: boolean }>) {
    return guard ? <>{children}</> : null;
  };
  Stack.Screen = function Screen({ name }: { name: string }) {
    return <Text>{`screen:${name}`}</Text>;
  };
  return { Stack };
});

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const SIGNED_IN: RouteAccess = { canUseWorkspace: true, canUseAdmin: false, canUseAuth: false };
const GUEST: RouteAccess = { canUseWorkspace: false, canUseAdmin: false, canUseAuth: true };

type Answer = Response | Error | Promise<Response>;

/** Renders the stack with a fetch that answers from a queue, repeating the last answer when it runs out. */
async function setup(access: RouteAccess, answers: Answer[], emailVerified = true) {
  const queue = [...answers];
  const fetchMock = jest.fn(async () => {
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next as Response | Promise<Response>;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  await render(<WorkspaceStack access={access} emailVerified={emailVerified} userId="user-1" />, {
    wrapper,
  });
  return { fetchMock, queryClient };
}

const workspaces = (list: object[]) => Response.json({ workspaces: list });

describe('WorkspaceStack', () => {
  it('keeps the workspace screens mounted under a loading cover while the list loads', async () => {
    const { queryClient } = await setup(SIGNED_IN, [new Promise<Response>(() => undefined)]);

    expect(screen.getByTestId('workspace-check-loading')).toBeOnTheScreen();
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(screen.queryByText('screen:workspace/create')).toBeNull();
    await act(async () => queryClient.clear());
  });

  it('sends a user without a workspace to business setup', async () => {
    const { queryClient } = await setup(SIGNED_IN, [workspaces([])]);

    expect(await screen.findByText('screen:workspace/create')).toBeOnTheScreen();
    expect(screen.queryByText('screen:home')).toBeNull();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();
    await act(async () => queryClient.clear());
  });

  it('shows the workspace screens to a user who has a workspace', async () => {
    const { queryClient } = await setup(SIGNED_IN, [workspaces([WORKSPACE])]);

    await waitFor(() => expect(screen.queryByTestId('workspace-check-loading')).toBeNull());
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(screen.getByText('screen:account-settings')).toBeOnTheScreen();
    expect(screen.queryByText('screen:workspace/create')).toBeNull();
    await act(async () => queryClient.clear());
  });

  it('offers a retry when the first load fails, and recovers on success', async () => {
    const { fetchMock, queryClient } = await setup(SIGNED_IN, [
      Response.json({ error: { code: 'internal_error', message: 'Failed' } }, { status: 500 }),
      workspaces([WORKSPACE]),
    ]);

    expect(await screen.findByTestId('workspace-check-failed')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByTestId('workspace-check-failed')).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    await act(async () => queryClient.clear());
  });

  it('keeps the screens when a later refresh fails but the list is already known', async () => {
    const { queryClient } = await setup(SIGNED_IN, [
      workspaces([WORKSPACE]),
      new TypeError('Network request failed'),
    ]);
    await waitFor(() => expect(screen.queryByTestId('workspace-check-loading')).toBeNull());

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    });

    expect(screen.queryByTestId('workspace-check-failed')).toBeNull();
    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    await act(async () => queryClient.clear());
  });

  it('lets an unverified seller reach verification and sign-out without checking membership', async () => {
    const { fetchMock, queryClient } = await setup(SIGNED_IN, [workspaces([])], false);

    expect(screen.getByText('screen:home')).toBeOnTheScreen();
    expect(screen.getByText('screen:account-settings')).toBeOnTheScreen();
    expect(screen.queryByText('screen:workspace/create')).toBeNull();
    expect(screen.queryByText('screen:index')).toBeNull();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => queryClient.clear());
  });

  it('offers recovery when a cached empty list fails to refresh', async () => {
    const { queryClient } = await setup(SIGNED_IN, [
      workspaces([]),
      new TypeError('Network request failed'),
    ]);
    expect(await screen.findByText('screen:workspace/create')).toBeOnTheScreen();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    });

    expect(await screen.findByTestId('workspace-check-failed')).toBeOnTheScreen();
    await act(async () => queryClient.clear());
  });

  it('shows only the auth screens to a guest and never loads workspaces', async () => {
    const { fetchMock, queryClient } = await setup(GUEST, [workspaces([])]);

    expect(screen.getByText('screen:(auth)')).toBeOnTheScreen();
    expect(screen.queryByText('screen:home')).toBeNull();
    expect(screen.queryByText('screen:workspace/create')).toBeNull();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => queryClient.clear());
  });

  it('adds the admin screen for an administrator', async () => {
    const { queryClient } = await setup({ ...SIGNED_IN, canUseAdmin: true }, [
      workspaces([WORKSPACE]),
    ]);

    expect(await screen.findByText('screen:admin/index')).toBeOnTheScreen();
    await act(async () => queryClient.clear());
  });
});
