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

jest.mock('@/shell/workspaceSelectionStorage', () => ({
  workspaceSelectionStorage: {
    read: jest.fn(async () => null),
    write: jest.fn(async () => undefined),
  },
}));

const USER_A = 'a1111111-1111-4111-8111-111111111111';
const USER_B = 'b2222222-2222-4222-8222-222222222222';
const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const SIGNED_IN: RouteAccess = { canUseWorkspace: true, canUseAdmin: false, canUseAuth: false };

const workspaces = (list: object[]) => Response.json({ workspaces: list });
const refusal = () =>
  Response.json({ error: { code: 'unauthorized', message: 'Sign in.' } }, { status: 401 });

/** Renders the stack for a user over a fetch that answers from a queue; the user can be swapped with rerender. */
async function setup(answers: (() => Response | Promise<Response>)[]) {
  const queue = [...answers];
  const fetchMock = jest.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error('No answer queued.');
    return next();
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 } },
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await render(<WorkspaceStack access={SIGNED_IN} userId={USER_A} />, { wrapper });
  return { ...rendered, fetchMock, queryClient };
}

describe('WorkspaceStack: a refused or replaced workspace list', () => {
  it('drops the workspace screens and offers a retry when a refresh is refused, then recovers on the retry', async () => {
    const { fetchMock, queryClient } = await setup([
      () => workspaces([WORKSPACE]),
      refusal,
      () => workspaces([WORKSPACE]),
    ]);
    await waitFor(() => expect(screen.queryByTestId('workspace-check-loading')).toBeNull());
    expect(screen.getByText('screen:(workspace)')).toBeOnTheScreen();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    });

    // Nothing the seller saw before the refusal stays on screen.
    expect(await screen.findByTestId('workspace-check-failed')).toBeOnTheScreen();
    expect(screen.queryByText('screen:(workspace)')).toBeNull();
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByTestId('workspace-check-failed')).toBeNull());
    expect(screen.getByText('screen:(workspace)')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => queryClient.clear());
  });

  it('shows the loading cover, not the previous user’s workspaces, when another user takes over', async () => {
    let answerForB: (response: Response) => void = () => undefined;
    const { fetchMock, rerender, queryClient } = await setup([
      () => workspaces([WORKSPACE]),
      () => new Promise<Response>((resolve) => (answerForB = resolve)),
    ]);
    await waitFor(() => expect(screen.queryByTestId('workspace-check-loading')).toBeNull());

    await rerender(<WorkspaceStack access={SIGNED_IN} userId={USER_B} />);

    expect(await screen.findByTestId('workspace-check-loading')).toBeOnTheScreen();
    expect(queryClient.getQueryData(['workspaces', USER_B])).toBeUndefined();
    await act(async () => answerForB(workspaces([])));
    expect(await screen.findByText('screen:workspace/create')).toBeOnTheScreen();
    expect(screen.queryByText('screen:(workspace)')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => queryClient.clear());
  });
});
