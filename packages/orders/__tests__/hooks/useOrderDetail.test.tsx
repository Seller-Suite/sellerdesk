import { act, renderHook, waitFor } from '@testing-library/react-native';

import { orderDetailQueryKey } from '../../src/hooks/orderQueryKeys';
import { useOrderDetail } from '../../src/hooks/useOrderDetail';
import type { OrderTarget } from '../../src/api/orderRequests';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
  type FakeRequest,
} from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildOrderTarget,
  ORDER_ID,
  SECOND_USER_ID,
  SECOND_WORKSPACE_ID,
  USER_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;

/** Answers reads from a mutable script: the order until `refuseWith` is set, then that refusal. */
function createScriptedReads() {
  const state: { refuseWith: Response | null } = { refuseWith: null };
  const api = createFakeApi(() => state.refuseWith ?? jsonResponse({ order: buildOrderDetail() }));
  return { api, state };
}

describe('useOrderDetail', () => {
  it('loads the order under a key that holds the workspace, user, role and order', async () => {
    const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));
    const queryClient = createTestQueryClient();

    const { result } = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.orderNumber).toBe('ORD-000123');
    expect(api.requests[0]).toMatchObject({ method: 'GET', path: BASE_PATH });
    expect(queryClient.getQueryData(orderDetailQueryKey(TARGET))).toBeDefined();
  });

  it('keeps the workspace id at index 2 and adds the user and a stable role string', () => {
    const reordered = buildOrderTarget({ permissions: ['orders.recordRefund', 'orders.read'] });
    const shuffled = buildOrderTarget({ permissions: ['orders.read', 'orders.recordRefund'] });

    expect(orderDetailQueryKey(reordered)).toEqual([
      'orders',
      'detail',
      WORKSPACE_ID,
      USER_ID,
      'orders.read,orders.recordRefund',
      ORDER_ID,
    ]);
    expect(orderDetailQueryKey(reordered)).toEqual(orderDetailQueryKey(shuffled));
  });

  it.each([
    ['user', { userId: '' }],
    ['workspace', { workspaceId: '' }],
    ['order', { orderId: '' }],
  ])('sends nothing when the %s is missing and refuses the read', async (_name, overrides) => {
    const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));

    const { result } = await renderHook(() => useOrderDetail(buildOrderTarget(overrides)), {
      wrapper: createApiWrapper(api),
    });

    expect(api.requests).toHaveLength(0);
    expect(result.current.data).toBeUndefined();
    expect(result.current.isAccessLost).toBe(true);
  });

  it('sends nothing and shows no order when the member lacks the read permission', async () => {
    const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));

    const { result } = await renderHook(
      () => useOrderDetail(buildOrderTarget({ permissions: ['orders.create'] })),
      { wrapper: createApiWrapper(api) }
    );

    expect(api.requests).toHaveLength(0);
    expect(result.current.data).toBeUndefined();
    expect(result.current.isError).toBe(true);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
  ])(
    'hides the order, removes its cache and stops reading when a refetch answers %i',
    async (status, code) => {
      const { api, state } = createScriptedReads();
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
      const { result } = await renderHook(() => useOrderDetail(TARGET), {
        wrapper: createApiWrapper(api, queryClient),
      });
      await waitFor(() => expect(result.current.data).toBeDefined());

      state.refuseWith = errorResponse(status, code, 'Refused.');
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(TARGET) });
      });

      await waitFor(() => expect(result.current.isAccessLost).toBe(true));
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(orderDetailQueryKey(TARGET))).toBeUndefined();
      const requestsAfterRefusal = api.requests.length;
      await act(async () => {
        result.current.refetch();
        await Promise.resolve();
      });
      expect(api.requests).toHaveLength(requestsAfterRefusal);
    }
  );

  it('clears every cached order on a 401, and only the workspace on a 403', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    const otherWorkspaceKey = ['orders', 'list', SECOND_WORKSPACE_ID] as const;
    const otherOrderKey = orderDetailQueryKey(buildOrderTarget({ orderId: 'other-order' }));
    const refuse = async (status: number) => {
      queryClient.setQueryData(otherWorkspaceKey, { marker: 'other-workspace' });
      queryClient.setQueryData(otherOrderKey, { marker: 'other-order' });
      const api = createFakeApi(() => errorResponse(status, 'refused', 'Refused.'));
      await renderHook(() => useOrderDetail(TARGET), {
        wrapper: createApiWrapper(api, queryClient),
      });
      await waitFor(() => expect(api.requests.length).toBeGreaterThan(0));
      await act(async () => {
        await Promise.resolve();
      });
    };

    await refuse(403);
    await waitFor(() => expect(queryClient.getQueryData(otherOrderKey)).toBeUndefined());
    expect(queryClient.getQueryData(otherWorkspaceKey)).toBeDefined();

    await refuse(401);
    await waitFor(() => expect(queryClient.getQueryData(otherWorkspaceKey)).toBeUndefined());
  });

  it('removes only the missing order on a 404', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    const siblingKey = orderDetailQueryKey(buildOrderTarget({ orderId: 'sibling-order' }));
    queryClient.setQueryData(siblingKey, { marker: 'sibling' });
    const api = createFakeApi(() => errorResponse(404, 'not_found', 'Missing.'));

    const { result } = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await waitFor(() => expect(result.current.isAccessLost).toBe(true));
    expect(queryClient.getQueryData(siblingKey)).toBeDefined();
  });

  it('asks the server once, not in a loop, after a refusal', async () => {
    const api = createFakeApi(() => errorResponse(403, 'forbidden', 'No.'));

    const { result } = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api),
    });

    await waitFor(() => expect(result.current.isAccessLost).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(api.requests).toHaveLength(1);
  });

  it('does not show a refused order again when the screen reopens on the same client', async () => {
    const { api, state } = createScriptedReads();
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    const first = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await waitFor(() => expect(first.result.current.data).toBeDefined());
    state.refuseWith = errorResponse(403, 'forbidden', 'No.');
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(TARGET) });
    });
    await waitFor(() => expect(first.result.current.isAccessLost).toBe(true));
    await first.unmount();

    const reopened = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    expect(reopened.result.current.data).toBeUndefined();
    await waitFor(() => expect(reopened.result.current.isAccessLost).toBe(true));
  });

  it('keeps the order and reports the failure when a refetch fails on the connection', async () => {
    let fails = false;
    const api = createFakeApi(() => {
      if (fails) throw new TypeError('Network request failed');
      return jsonResponse({ order: buildOrderDetail() });
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
    const { result } = await renderHook(() => useOrderDetail(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await waitFor(() => expect(result.current.data).toBeDefined());

    fails = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(TARGET) });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isAccessLost).toBe(false);
    expect(result.current.data?.orderNumber).toBe('ORD-000123');
  });

  describe('when the scope changes', () => {
    /** Renders the hook with a changeable target and returns a function that switches it. */
    async function renderChangingScope(
      respond: (request: FakeRequest) => Response | Promise<Response>
    ) {
      const api = createFakeApi(respond);
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
      let target: OrderTarget = TARGET;
      const rendered = await renderHook(() => useOrderDetail(target), {
        wrapper: createApiWrapper(api, queryClient),
      });
      await waitFor(() => expect(rendered.result.current.data).toBeDefined());
      return {
        ...rendered,
        api,
        queryClient,
        switchTo: async (next: OrderTarget) => {
          target = next;
          await rendered.rerender({});
        },
      };
    }

    it("drops the previous user's order and reads again for a different user", async () => {
      const scope = await renderChangingScope(() => jsonResponse({ order: buildOrderDetail() }));

      await scope.switchTo(buildOrderTarget({ userId: SECOND_USER_ID }));

      expect(scope.queryClient.getQueryData(orderDetailQueryKey(TARGET))).toBeUndefined();
      await waitFor(() => expect(scope.api.requests).toHaveLength(2));
    });

    it('drops the order cached for a stronger role when the role is downgraded', async () => {
      const scope = await renderChangingScope(() => jsonResponse({ order: buildOrderDetail() }));

      await scope.switchTo(buildOrderTarget({ permissions: ['orders.read'] }));

      expect(scope.queryClient.getQueryData(orderDetailQueryKey(TARGET))).toBeUndefined();
      await waitFor(() => expect(scope.api.requests).toHaveLength(2));
    });

    it('shows no order and sends nothing once the read permission is withdrawn', async () => {
      const scope = await renderChangingScope(() => jsonResponse({ order: buildOrderDetail() }));

      await scope.switchTo(buildOrderTarget({ permissions: [] }));

      expect(scope.result.current.data).toBeUndefined();
      expect(scope.result.current.isAccessLost).toBe(true);
      expect(scope.api.requests).toHaveLength(1);
    });

    it('ignores a late answer that belongs to the previous workspace', async () => {
      let releaseFirst: (response: Response) => void = () => undefined;
      let call = 0;
      const api = createFakeApi(() => {
        call += 1;
        return call === 1
          ? new Promise<Response>((resolve) => {
              releaseFirst = resolve;
            })
          : jsonResponse({ order: buildOrderDetail({ orderNumber: 'ORD-SECOND' }) });
      });
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
      let target: OrderTarget = TARGET;
      const rendered = await renderHook(() => useOrderDetail(target), {
        wrapper: createApiWrapper(api, queryClient),
      });

      target = buildOrderTarget({ workspaceId: SECOND_WORKSPACE_ID });
      await rendered.rerender({});
      await waitFor(() => expect(rendered.result.current.data?.orderNumber).toBe('ORD-SECOND'));
      await act(async () => {
        releaseFirst(jsonResponse({ order: buildOrderDetail({ orderNumber: 'ORD-FIRST' }) }));
        await Promise.resolve();
      });

      expect(rendered.result.current.data?.orderNumber).toBe('ORD-SECOND');
      expect(queryClient.getQueryData(orderDetailQueryKey(TARGET))).toBeUndefined();
    });
  });
});
