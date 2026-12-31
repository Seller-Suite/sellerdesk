import { onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  removeOrderDetailsOutsideScope,
  returnPositionQueryKey,
} from '../../src/hooks/orderQueryKeys';
import { useReturnPosition } from '../../src/hooks/useReturnPosition';
import { useRestockReturn } from '../../src/hooks/useRestockReturn';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
} from '../utils/fakeApi';
import { seedVerifiedGuard } from '../utils/restockGuard';
import {
  buildOrderTarget,
  buildRestockResult,
  buildReturnPosition,
  LINE_ID,
  ORDER_ID,
  SECOND_USER_ID,
  SECOND_WORKSPACE_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();

describe('useReturnPosition', () => {
  it('reads this order only, with the validated position', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api),
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(api.requests).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/return-position`,
      }),
    ]);
    expect(result.current.isAccessLost).toBe(false);
  });

  it('sends nothing for an incomplete target or a member without orders.read', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));
    const wrapper = createApiWrapper(api);
    const blocked = await renderHook(
      () => useReturnPosition(buildOrderTarget({ permissions: ['orders.create'] })),
      { wrapper }
    );
    const incomplete = await renderHook(
      () => useReturnPosition(buildOrderTarget({ orderId: '' })),
      { wrapper }
    );

    expect(api.requests).toHaveLength(0);
    expect(blocked.result.current.isAccessLost).toBe(true);
    expect(blocked.result.current.data).toBeUndefined();
    expect(incomplete.result.current.data).toBeUndefined();
  });

  it.each([401, 403, 404])(
    'latches a %s for the visit, hands it to the order detail once and never retries',
    async (status) => {
      const api = createFakeApi(() => errorResponse(status, 'refused', 'Refused.'));
      const onAccessLost = jest.fn();
      const { result } = await renderHook(() => useReturnPosition(TARGET, onAccessLost), {
        wrapper: createApiWrapper(api),
      });

      await waitFor(() => expect(result.current.isAccessLost).toBe(true));
      expect(result.current.data).toBeUndefined();
      expect(api.requests).toHaveLength(1);
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(onAccessLost).toHaveBeenCalledWith(expect.objectContaining({ status }));
      await act(async () => result.current.refetch());
      expect(api.requests).toHaveLength(1);
    }
  );

  it('stays latched when a later refresh would answer 500 or succeed', async () => {
    let calls = 0;
    const api = createFakeApi(() => {
      calls += 1;
      return calls === 1
        ? errorResponse(403, 'forbidden', 'No.')
        : errorResponse(500, 'internal_error', 'Server error.');
    });
    const onAccessLost = jest.fn();
    const { result } = await renderHook(() => useReturnPosition(TARGET, onAccessLost), {
      wrapper: createApiWrapper(api),
    });

    await waitFor(() => expect(result.current.isAccessLost).toBe(true));
    await act(async () => result.current.refetch());
    expect(await result.current.refetchVerified()).toBeNull();

    expect(result.current.isAccessLost).toBe(true);
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(api.requests).toHaveLength(1);
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('ignores a refusal that arrives after the visit ended', async () => {
    let release: (response: Response) => void = () => undefined;
    const api = createFakeApi(() => new Promise<Response>((resolve) => (release = resolve)));
    const onAccessLost = jest.fn();
    const { unmount } = await renderHook(() => useReturnPosition(TARGET, onAccessLost), {
      wrapper: createApiWrapper(api),
    });
    await waitFor(() => expect(api.requests).toHaveLength(1));

    await unmount();
    await act(async () => release(errorResponse(403, 'forbidden', 'No.')));

    expect(onAccessLost).not.toHaveBeenCalled();
  });

  it('ignores a refusal that was sent under another scope', async () => {
    const releases: ((response: Response) => void)[] = [];
    const api = createFakeApi(() => new Promise<Response>((resolve) => releases.push(resolve)));
    const onAccessLost = jest.fn();
    let target = TARGET;
    const { result, rerender } = await renderHook(() => useReturnPosition(target, onAccessLost), {
      wrapper: createApiWrapper(api),
    });
    await waitFor(() => expect(api.requests).toHaveLength(1));

    target = buildOrderTarget({ userId: SECOND_USER_ID });
    await rerender({});
    await act(async () => releases[0]!(errorResponse(404, 'not_found', 'Gone.')));

    expect(onAccessLost).not.toHaveBeenCalled();
    expect(result.current.isAccessLost).toBe(false);
  });

  it('sends nothing from a retry kept from before the visit retired, was refused or changed scope', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));
    let target = TARGET;
    const { result, rerender, unmount } = await renderHook(() => useReturnPosition(target), {
      wrapper: createApiWrapper(api),
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    const keptRetry = result.current.refetch;
    const keptVerified = result.current.refetchVerified;
    const keptIsCurrent = result.current.isCurrent;
    expect(api.requests).toHaveLength(1);

    target = buildOrderTarget({ userId: SECOND_USER_ID });
    await rerender({});
    await waitFor(() => expect(api.requests).toHaveLength(2));
    await act(async () => keptRetry());
    expect(await keptVerified()).toBeNull();
    expect(keptIsCurrent()).toBe(false);
    expect(api.requests).toHaveLength(2);

    const currentRetry = result.current.refetch;
    await unmount();
    await act(async () => currentRetry());
    expect(api.requests).toHaveLength(2);
  });

  it('sends nothing from a retry kept from before a refusal, however the later read would answer', async () => {
    const api = createFakeApi(() => errorResponse(403, 'forbidden', 'No.'));
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api),
    });
    const keptRetry = result.current.refetch;
    await waitFor(() => expect(result.current.isAccessLost).toBe(true));

    await act(async () => keptRetry());
    expect(await result.current.refetchVerified()).toBeNull();

    expect(api.requests).toHaveLength(1);
  });

  it('keeps nothing from an answer that arrives after the visit changed scope', async () => {
    const releases: ((response: Response) => void)[] = [];
    const api = createFakeApi(() => new Promise<Response>((resolve) => releases.push(resolve)));
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(returnPositionQueryKey(TARGET), { gcTime: Infinity });
    let target = TARGET;
    const { rerender } = await renderHook(() => useReturnPosition(target), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await waitFor(() => expect(api.requests).toHaveLength(1));

    target = buildOrderTarget({ userId: SECOND_USER_ID });
    await rerender({});
    await act(async () => releases[0]!(jsonResponse(buildReturnPosition())));

    expect(queryClient.getQueryData(returnPositionQueryKey(TARGET))).toBeUndefined();
  });

  it('fails a verification at once while offline, queues nothing and reads nothing after reconnecting for it', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api),
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(api.requests).toHaveLength(1);
    onlineManager.setOnline(false);
    try {
      let proof: unknown = 'unset';
      await act(async () => {
        proof = await result.current.refetchVerified();
      });
      expect(proof).toBeNull();
      expect(result.current.isFetching).toBe(false);
      expect(api.requests).toHaveLength(1);
    } finally {
      await act(async () => onlineManager.setOnline(true));
    }
    // Reconnecting may refresh the read on its own; it never sends anything but reads.
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(api.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('counts a read paused for a connection as unsettled', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));
    const queryClient = createTestQueryClient();
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    onlineManager.setOnline(false);
    try {
      await act(async () => {
        void queryClient.refetchQueries({ queryKey: returnPositionQueryKey(TARGET) });
      });
      expect(queryClient.getQueryState(returnPositionQueryKey(TARGET))?.fetchStatus).toBe('paused');
      await waitFor(() => expect(result.current.isFetching).toBe(true));
    } finally {
      await act(async () => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it('proves the position afresh, and gives nothing back for a failed read', async () => {
    let calls = 0;
    const api = createFakeApi(() => {
      calls += 1;
      return calls === 2
        ? errorResponse(500, 'internal_error', 'Server error.')
        : jsonResponse(buildReturnPosition());
    });
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api),
    });
    await waitFor(() => expect(result.current.data).toBeDefined());

    let failed: unknown = 'unset';
    await act(async () => {
      failed = await result.current.refetchVerified();
    });
    expect(failed).toBeNull();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isAccessLost).toBe(false);

    let proof: unknown = null;
    await act(async () => {
      proof = await result.current.refetchVerified();
    });
    expect(proof).toEqual(buildReturnPosition());
    expect(api.requests).toHaveLength(3);
  });

  it('keeps a failed read as a retryable error without losing access', async () => {
    let calls = 0;
    const api = createFakeApi(() => {
      calls += 1;
      return calls === 1
        ? errorResponse(500, 'internal_error', 'Server error.')
        : jsonResponse(buildReturnPosition());
    });
    const { result } = await renderHook(() => useReturnPosition(TARGET), {
      wrapper: createApiWrapper(api),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isAccessLost).toBe(false);
    await act(async () => result.current.refetch());
    await waitFor(() => expect(result.current.data).toBeDefined());
  });

  it('keys the cache by user, workspace, role and order, and removes other scopes', async () => {
    const queryClient = createTestQueryClient();
    const other = buildOrderTarget({ userId: SECOND_USER_ID });
    const otherWorkspace = buildOrderTarget({ workspaceId: SECOND_WORKSPACE_ID });
    const otherRole = buildOrderTarget({ permissions: ['orders.read'] });
    const keys = [TARGET, other, otherWorkspace, otherRole].map(returnPositionQueryKey);
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(4);
    expect(keys[0]![0]).toBe('orders');
    expect(keys[0]![1]).toBe('return-position');
    for (const key of keys) {
      queryClient.setQueryData(key, buildReturnPosition());
    }

    await removeOrderDetailsOutsideScope(queryClient, TARGET);

    expect(queryClient.getQueryData(returnPositionQueryKey(TARGET))).toBeDefined();
    expect(queryClient.getQueryData(returnPositionQueryKey(other))).toBeUndefined();
    expect(queryClient.getQueryData(returnPositionQueryKey(otherWorkspace))).toBeUndefined();
    expect(queryClient.getQueryData(returnPositionQueryKey(otherRole))).toBeUndefined();
  });

  it('is refetched after a restock settles, success or refusal, because a restock changes the position and not the order', async () => {
    for (const respond of [
      () => jsonResponse(buildRestockResult(1)),
      () => errorResponse(409, 'idempotency_conflict', 'Already restocked.'),
    ]) {
      const api = createFakeApi(respond);
      const queryClient = createTestQueryClient();
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      const { guard } = seedVerifiedGuard(queryClient, TARGET, buildReturnPosition());
      const { result } = await renderHook(() => useRestockReturn(TARGET, guard), {
        wrapper: createApiWrapper(api, queryClient),
      });

      await act(async () => {
        result.current.mutate([{ orderItemId: LINE_ID, quantity: 1 }]);
      });

      await waitFor(() => expect(result.current.isIdle).toBe(false));
      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({ queryKey: returnPositionQueryKey(TARGET) })
      );
    }
  });
});
