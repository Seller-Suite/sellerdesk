import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { orderDetailQueryKey } from '../../src/hooks/orderQueryKeys';
import { useRestockReturn } from '../../src/hooks/useRestockReturn';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
} from '../utils/fakeApi';
import { buildRestockResult, LINE_ID, buildOrderTarget } from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const LINES = [{ orderItemId: LINE_ID, quantity: 1 }];

describe('useRestockReturn', () => {
  it('sends the inspected lines once and refetches the detail after the server answers', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = await renderHook(() => useRestockReturn(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await act(async () => {
      result.current.mutate(LINES);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.body).toEqual({ lines: LINES });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderDetailQueryKey(TARGET),
    });
  });

  it('does not retry a refused restock, because a repeat would be refused again', async () => {
    const api = createFakeApi(() =>
      errorResponse(409, 'idempotency_conflict', 'Already restocked.')
    );
    const retryingClient = new QueryClient({
      defaultOptions: { mutations: { retry: 3, gcTime: 0 }, queries: { gcTime: 0 } },
    });
    const { result } = await renderHook(() => useRestockReturn(TARGET), {
      wrapper: createApiWrapper(api, retryingClient),
    });

    await act(async () => {
      result.current.mutate(LINES);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(api.requests).toHaveLength(1);
  });
});
