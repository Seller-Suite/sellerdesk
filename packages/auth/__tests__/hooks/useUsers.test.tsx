import { ApiError, createApiClient, useApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { StaleAdminRead, type AdminReadVisit } from '../../src/hooks/useAdminReadVisit';
import { useUsers } from '../../src/hooks/useUsers';
import type { AdminReadScope } from '../../src/types';

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: jest.fn(),
}));

const scope: AdminReadScope = { adminId: 'admin-1', sessionId: 'session-1', clientRevision: 0 };
const forbidden = () =>
  Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 });

/** Builds a visit double whose liveness a test can flip. */
function createVisit(): AdminReadVisit & { live: { current: boolean } } {
  const live = { current: true };
  const refuse = jest.fn(() => {
    live.current = false;
  });
  return { live, refused: false, refuse, isCurrent: () => live.current };
}

/** Mounts the hook under an isolated client that never waits between retries. */
async function mountUsers(
  fetcher: jest.Mock,
  visit: AdminReadVisit,
  page = 1,
  readScope: AdminReadScope = scope,
  ready = true
) {
  jest
    .mocked(useApiClient)
    .mockReturnValue(createApiClient('https://api.example.test', { fetch: fetcher }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = await renderHook(() => useUsers(readScope, page, visit, ready), { wrapper });
  return { ...view, queryClient };
}

describe('useUsers', () => {
  it('reads one page under a key isolating account, session, client and page', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [], hasNextPage: false }));
    const { result, queryClient } = await mountUsers(fetcher, createVisit(), 2);

    await waitFor(() => expect(result.current.data).toEqual({ users: [], hasNextPage: false }));
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.example.test/api/auth/admin/users?page=2',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(queryClient.getQueryCache().getAll()[0]?.queryKey).toEqual([
      'admin',
      'users',
      'admin-1',
      'session-1',
      0,
      2,
    ]);
  });

  it('latches the visit on a refusal and never retries it', async () => {
    const fetcher = jest.fn(async () => forbidden());
    const visit = createVisit();
    const { result } = await mountUsers(fetcher, visit);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(visit.refuse).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure a bounded number of times without latching', async () => {
    const fetcher = jest.fn(async () =>
      Response.json({ error: { code: 'unavailable', message: 'x' } }, { status: 503 })
    );
    const visit = createVisit();
    const { result } = await mountUsers(fetcher, visit);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('discards a success that arrives after the visit was retired', async () => {
    let release: (response: Response) => void = () => undefined;
    const fetcher = jest.fn(() => new Promise<Response>((resolve) => (release = resolve)));
    const visit = createVisit();
    const { result } = await mountUsers(fetcher, visit);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    visit.live.current = false;
    release(Response.json({ users: [{ id: 'leak' }], hasNextPage: false }));

    await waitFor(() => expect(result.current.error).toBeInstanceOf(StaleAdminRead));
    expect(result.current.data).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not request anything for a visit that is already retired', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [], hasNextPage: false }));
    const visit = createVisit();
    visit.live.current = false;
    const { result } = await mountUsers(fetcher, visit);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(StaleAdminRead));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads nothing while the host session is not settled', async () => {
    const fetcher = jest.fn(async () => Response.json({ users: [], hasNextPage: false }));
    const { result } = await mountUsers(fetcher, createVisit(), 1, scope, false);

    expect(result.current.fetchStatus).toBe('idle');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
