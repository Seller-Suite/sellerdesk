import { createApiClient, useApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';

import AdminRoute from '@/app/admin/index';
import { authClient } from '@/lib/authClient';

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: jest.fn(),
}));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: jest.fn() } }));

const asha = {
  id: '1',
  name: 'Asha',
  email: 'asha@example.test',
  role: 'admin',
  emailVerified: true,
};
const forbidden = () =>
  Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 });

type Phase = 'settled' | 'refetching';
let phase: Phase = 'settled';
let session = {
  user: { id: 'u1', emailVerified: true, role: 'admin' },
  session: { id: 's1', userId: 'u1' },
};
const refetch = jest.fn();

/** Reports the current synthetic session and its revalidation phase to the route. */
function mockSession() {
  jest.mocked(authClient.useSession).mockImplementation(
    () =>
      ({
        data: session,
        isPending: false,
        isRefetching: phase === 'refetching',
        error: null,
        refetch,
      }) as unknown as ReturnType<typeof authClient.useSession>
  );
}

/** Mounts the real route and screen over a controlled transport. */
function mountRoute(fetcher: jest.Mock) {
  const client = createApiClient('https://api.example.test', { fetch: fetcher });
  jest.mocked(useApiClient).mockReturnValue(client);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  /** Builds a fresh element each time, so a rerender is never skipped as identical. */
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <AdminRoute />
    </QueryClientProvider>
  );
  return { tree, queryClient };
}

beforeEach(() => {
  phase = 'settled';
  session = {
    user: { id: 'u1', emailVerified: true, role: 'admin' },
    session: { id: 's1', userId: 'u1' },
  };
  refetch.mockReset();
  mockSession();
});

describe('AdminRoute with the real admin screen', () => {
  it('reads and shows users for a settled administrator session', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [asha], hasNextPage: false }));
    const { tree } = mountRoute(fetcher);
    await render(tree());

    expect(await screen.findByText('Asha')).toBeOnTheScreen();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads exactly once when the server refuses an administrator-looking session, even as it is re-proved', async () => {
    const fetcher = jest.fn(async () => forbidden());
    refetch.mockImplementation(async () => {
      phase = 'refetching';
    });
    const { tree } = mountRoute(fetcher);
    const view = await render(tree());

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    await view.rerender(tree());
    phase = 'settled';
    await view.rerender(tree());
    await act(async () => undefined);

    expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the list and page through a revalidation, hiding users meanwhile and re-reading after', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [asha], hasNextPage: false }));
    const { tree } = mountRoute(fetcher);
    const view = await render(tree());
    await screen.findByText('Asha');

    phase = 'refetching';
    await view.rerender(tree());
    expect(screen.queryByText('Asha')).toBeNull();
    expect(screen.getByText('Loading users…')).toBeOnTheScreen();

    phase = 'settled';
    await view.rerender(tree());
    expect(await screen.findByText('Asha')).toBeOnTheScreen();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shows the refusal and reads nothing after a revoked role or swapped non-admin account', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [asha], hasNextPage: false }));
    const { tree, queryClient } = mountRoute(fetcher);
    const view = await render(tree());
    await screen.findByText('Asha');

    session = {
      user: { id: 'u1', emailVerified: true, role: 'user' },
      session: { id: 's1', userId: 'u1' },
    };
    await view.rerender(tree());

    expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.');
    expect(screen.queryByText('Asha')).toBeNull();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['admin'] })).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
