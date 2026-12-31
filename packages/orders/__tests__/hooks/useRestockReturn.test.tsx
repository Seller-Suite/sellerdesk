import { QueryClient, onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { orderDetailQueryKey, returnPositionQueryKey } from '../../src/hooks/orderQueryKeys';
import { useRestockReturn, type RestockGuard } from '../../src/hooks/useRestockReturn';
import { RestockPreconditionError } from '../../src/utils';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
} from '../utils/fakeApi';
import {
  buildOrderTarget,
  buildRestockResult,
  buildReturnPosition,
  LINE_ID,
} from '../utils/orderFixtures';
import { seedVerifiedGuard } from '../utils/restockGuard';

const TARGET = buildOrderTarget();
const LINES = [{ orderItemId: LINE_ID, quantity: 1 }];
const POSITION = buildReturnPosition();

/** Mounts the hook over a cache holding a settled position and a guard that vouches for it. */
async function mountVerified(
  respond: Parameters<typeof createFakeApi>[0],
  queryClient: QueryClient = createTestQueryClient()
) {
  const api = createFakeApi(respond);
  const { guard, state } = seedVerifiedGuard(queryClient, TARGET, POSITION);
  const rendered = await renderHook(() => useRestockReturn(TARGET, guard), {
    wrapper: createApiWrapper(api, queryClient),
  });
  return { api, queryClient, guard, state, ...rendered };
}

/** Sends the lines and waits for the mutation to leave idle. */
async function sendLines(result: { current: ReturnType<typeof useRestockReturn> }) {
  await act(async () => {
    result.current.mutate(LINES);
  });
  await waitFor(() => expect(result.current.isIdle).toBe(false));
}

describe('useRestockReturn', () => {
  it('sends the inspected lines once and refetches the detail after the server answers', async () => {
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { api, result } = await mountVerified(
      () => jsonResponse(buildRestockResult(1)),
      queryClient
    );

    await sendLines(result);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.body).toEqual({ lines: LINES });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: orderDetailQueryKey(TARGET) });
  });

  it('does not retry a refused restock, because a repeat would be refused again', async () => {
    const retryingClient = new QueryClient({
      defaultOptions: { mutations: { retry: 3, gcTime: 0 }, queries: { gcTime: 0 } },
    });
    const { api, result } = await mountVerified(
      () => errorResponse(409, 'idempotency_conflict', 'Already restocked.'),
      retryingClient
    );

    await sendLines(result);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    ['the owner is no longer live', () => ({ isLive: () => false }), 'retired'],
    ['no position was verified', () => ({ verifiedPosition: () => null }), 'stale'],
    [
      'the cached position is not the one that was verified',
      () => ({ verifiedPosition: () => buildReturnPosition() }),
      'stale',
    ],
  ] as const)('sends nothing when %s', async (_name, spoil, reason) => {
    const queryClient = createTestQueryClient();
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const { guard } = seedVerifiedGuard(queryClient, TARGET, POSITION);
    const spoiled: RestockGuard = { ...guard, ...spoil() };
    const { result } = await renderHook(() => useRestockReturn(TARGET, spoiled), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await sendLines(result);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(RestockPreconditionError);
    expect((result.current.error as RestockPreconditionError).reason).toBe(reason);
    expect(api.requests).toHaveLength(0);
  });

  it('sends nothing while the position query is refetching', async () => {
    const queryClient = createTestQueryClient();
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const { guard } = seedVerifiedGuard(queryClient, TARGET, POSITION);
    const { result } = await renderHook(() => useRestockReturn(TARGET, guard), {
      wrapper: createApiWrapper(api, queryClient),
    });
    let release: (value: unknown) => void = () => undefined;
    void queryClient.fetchQuery({
      queryKey: returnPositionQueryKey(TARGET),
      queryFn: () => new Promise((resolve) => (release = resolve)),
      staleTime: 0,
    });

    await sendLines(result);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as RestockPreconditionError).reason).toBe('stale');
    expect(api.requests).toHaveLength(0);
    release(POSITION);
  });

  it('sends nothing when the position query holds an error from a failed read', async () => {
    const queryClient = createTestQueryClient();
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const { guard } = seedVerifiedGuard(queryClient, TARGET, POSITION);
    const { result } = await renderHook(() => useRestockReturn(TARGET, guard), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await act(async () => {
      await queryClient
        .fetchQuery({
          queryKey: returnPositionQueryKey(TARGET),
          queryFn: () => Promise.reject(new Error('boom')),
          staleTime: 0,
        })
        .catch(() => undefined);
    });

    await sendLines(result);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as RestockPreconditionError).reason).toBe('stale');
    expect(api.requests).toHaveLength(0);
  });

  it('refuses when the guard rejects the lines about to be sent', async () => {
    const queryClient = createTestQueryClient();
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const { guard } = seedVerifiedGuard(queryClient, TARGET, POSITION);
    const strict: RestockGuard = { ...guard, check: () => 'lineChanged' };
    const { result } = await renderHook(() => useRestockReturn(TARGET, strict), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await sendLines(result);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as RestockPreconditionError).reason).toBe('lineChanged');
    expect(api.requests).toHaveLength(0);
  });

  it('sends nothing while offline, and nothing replays when the connection returns', async () => {
    const { api, result } = await mountVerified(() => jsonResponse(buildRestockResult(1)));
    onlineManager.setOnline(false);
    try {
      await sendLines(result);
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect((result.current.error as RestockPreconditionError).reason).toBe('offline');
      expect(result.current.isPaused).toBe(false);
      expect(api.requests).toHaveLength(0);

      await act(async () => onlineManager.setOnline(true));
      expect(api.requests).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('sends nothing while the position query is paused waiting for a connection', async () => {
    const queryClient = createTestQueryClient();
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const { guard } = seedVerifiedGuard(queryClient, TARGET, POSITION);
    const { result } = await renderHook(() => useRestockReturn(TARGET, guard), {
      wrapper: createApiWrapper(api, queryClient),
    });
    onlineManager.setOnline(false);
    try {
      void queryClient.fetchQuery({
        queryKey: returnPositionQueryKey(TARGET),
        queryFn: () => Promise.resolve(POSITION),
        staleTime: 0,
      });
      expect(queryClient.getQueryState(returnPositionQueryKey(TARGET))?.fetchStatus).toBe('paused');
      onlineManager.setOnline(true);
      // Back online the paused read is still unsettled at this instant; the send must refuse, not wait.
      onlineManager.setOnline(false);

      await sendLines(result);

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(api.requests).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
