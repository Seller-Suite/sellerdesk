import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  DEFAULT_BUSINESS_CATEGORY,
  IDEMPOTENCY_KEY_HEADER,
  WorkspaceRole,
  type CreateWorkspaceRequest,
} from '@repo/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { useCreateWorkspace } from '@/workspaces/hooks/useCreateWorkspace';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT: CreateWorkspaceRequest = {
  name: 'Acme',
  category: DEFAULT_BUSINESS_CATEGORY,
  country: 'IN',
  currency: 'INR',
};

type FetchCall = [RequestInfo | URL, RequestInit?];

const queryClients: QueryClient[] = [];

/** Sets up the hook with a fetch that answers from the queue, and returns the keys each request sent. */
async function setup(responses: (Response | Error)[]) {
  const queue = [...responses];
  const fetchMock = jest.fn<Promise<Response>, FetchCall>(async () => {
    const next = queue.shift();
    if (!next) throw new Error('No response queued');
    if (next instanceof Error) throw next;
    return next;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
  });
  queryClients.push(queryClient);
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const { result } = await renderHook(() => useCreateWorkspace('user-1'), { wrapper });
  const sentKeys = () =>
    fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER));
  return { result, fetchMock, sentKeys, invalidate, queryClient };
}

/** A successful create response. */
function created(status: 200 | 201 = 201) {
  return Response.json({ workspace: WORKSPACE }, { status });
}

/** A failed response in the shared error envelope. */
function failure(status: number, code = 'internal_error') {
  return Response.json({ error: { code, message: 'Failed' } }, { status });
}

describe('useCreateWorkspace', () => {
  beforeEach(() => {
    jest.useFakeTimers({ advanceTimers: true });
  });

  afterEach(() => {
    for (const queryClient of queryClients.splice(0)) {
      queryClient.clear();
    }
    jest.useRealTimers();
  });

  it('sends a valid idempotency key and refreshes the workspace list on success', async () => {
    const { result, sentKeys, invalidate, queryClient } = await setup([created()]);
    const queryKey = [...WORKSPACES_QUERY_KEY, 'user-1'];
    // With gcTime: 0, only subscribed lists survive advancing the fake clock.
    const offline = jest.fn(async () => {
      throw new TypeError('Offline');
    });
    const lists = [queryKey, [...WORKSPACES_QUERY_KEY, 'user-2']].map((key) =>
      new QueryObserver(queryClient, {
        queryKey: key,
        queryFn: offline,
        initialData: [],
        staleTime: Infinity,
      }).subscribe(() => {})
    );
    try {
      await act(async () => {
        await result.current.mutateAsync(INPUT);
      });

      expect(sentKeys()).toHaveLength(1);
      expect(sentKeys()[0]).toMatch(/^[\x21-\x7E]{1,128}$/);
      expect(invalidate).toHaveBeenCalledWith({ queryKey, exact: true });
      await waitFor(() =>
        expect(queryClient.getQueryState(queryKey)?.error).toEqual(new TypeError('Offline'))
      );
      expect(offline).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(queryKey)).toEqual([WORKSPACE]);
      expect(queryClient.getQueryData([...WORKSPACES_QUERY_KEY, 'user-2'])).toEqual([]);
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data).toMatchObject({ replayed: false });
    } finally {
      lists.forEach((unsubscribe) => unsubscribe());
    }
  });

  it('retries a network failure with the same key and creates one workspace', async () => {
    const { result, sentKeys } = await setup([
      new TypeError('Network request failed'),
      created(200),
    ]);

    await act(async () => {
      const pending = result.current.mutateAsync(INPUT);
      await jest.advanceTimersByTimeAsync(5000);
      await pending;
    });

    const keys = sentKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(result.current.data).toMatchObject({ replayed: true });
  });

  it('retries a 5xx response with the same key', async () => {
    const { result, sentKeys } = await setup([failure(503), created()]);

    await act(async () => {
      const pending = result.current.mutateAsync(INPUT);
      await jest.advanceTimersByTimeAsync(5000);
      await pending;
    });

    expect(new Set(sentKeys()).size).toBe(1);
    expect(sentKeys()).toHaveLength(2);
  });

  it('gives up after the bounded number of retries', async () => {
    const { result, fetchMock } = await setup([
      failure(500),
      failure(500),
      failure(500),
      created(),
    ]);

    await act(async () => {
      const pending = result.current.mutateAsync(INPUT).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(20000);
      await pending;
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.isError).toBe(true);
  });

  it('does not retry a 4xx response and keeps the key for the same form', async () => {
    const { result, sentKeys } = await setup([failure(403, 'plan_limit_reached'), created()]);

    await act(async () => {
      await result.current.mutateAsync(INPUT).catch(() => undefined);
    });
    expect(sentKeys()).toHaveLength(1);

    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    const keys = sentKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('uses a new key when the form changed after a failed attempt', async () => {
    const { result, sentKeys } = await setup([failure(422, 'validation_failed'), created()]);

    await act(async () => {
      await result.current.mutateAsync(INPUT).catch(() => undefined);
    });
    await act(async () => {
      await result.current.mutateAsync({ ...INPUT, name: 'Acme Traders' });
    });

    const keys = sentKeys();
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('uses a new key for the next submission after a success', async () => {
    const { result, sentKeys } = await setup([created(), created()]);

    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });

    const keys = sentKeys();
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('sends the same key for a double submit of the same form', async () => {
    const { result, sentKeys } = await setup([created(), created(200)]);

    await act(async () => {
      await Promise.all([result.current.mutateAsync(INPUT), result.current.mutateAsync(INPUT)]);
    });

    const keys = sentKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('exposes the API error for a failed create', async () => {
    const { result } = await setup([failure(403, 'plan_limit_reached')]);

    await act(async () => {
      await result.current.mutateAsync(INPUT).catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 403, code: 'plan_limit_reached' });
  });

  it('keeps the key of an interrupted submission when another form is submitted meanwhile', async () => {
    const { result, sentKeys } = await setup([
      new TypeError('Network request failed'),
      created(),
      created(200),
    ]);
    const other = { ...INPUT, name: 'Acme Traders' };

    await act(async () => {
      const first = result.current.mutateAsync(INPUT);
      await Promise.resolve();
      await result.current.mutateAsync(other);
      await jest.advanceTimersByTimeAsync(5000);
      await first;
    });

    const keys = sentKeys();
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(keys[2]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('keeps the key of a failed form when another submission succeeds', async () => {
    const { result, sentKeys } = await setup([
      failure(403, 'plan_limit_reached'),
      created(),
      created(),
    ]);
    const other = { ...INPUT, name: 'Acme Traders' };

    await act(async () => {
      await result.current.mutateAsync(INPUT).catch(() => undefined);
    });
    await act(async () => {
      await result.current.mutateAsync(other);
    });
    await act(async () => {
      await result.current.mutateAsync(INPUT);
    });

    const keys = sentKeys();
    expect(keys[2]).toBe(keys[0]);
  });
  it('aborts a create that is still in flight when the screen unmounts, so no retry runs later', async () => {
    let sentSignal: AbortSignal | null | undefined;
    const fetchMock = jest.fn<Promise<Response>, FetchCall>(
      (_input, init) =>
        new Promise<Response>(() => {
          sentSignal = init?.signal;
        })
    );
    const queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
    queryClients.push(queryClient);
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
    const { result, unmount } = await renderHook(() => useCreateWorkspace('user-1'), { wrapper });

    await act(async () => {
      result.current.mutate(INPUT);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentSignal?.aborted).toBe(false);

    await unmount();

    expect(sentSignal?.aborted).toBe(true);
  });
});
