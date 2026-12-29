import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { orderDetailQueryKey } from '../../src/hooks/orderQueryKeys';
import { useOrderStep } from '../../src/hooks/useOrderStep';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
} from '../utils/fakeApi';
import { buildPublicOrder, buildOrderTarget } from '../utils/orderFixtures';

const TARGET = buildOrderTarget();

describe('useOrderStep', () => {
  it('sends the step once and refetches the order detail after the server answers', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ order: buildPublicOrder({ fulfilmentStatus: 'packed' }) })
    );
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = await renderHook(() => useOrderStep(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await act(async () => {
      result.current.mutate({ id: 'pack', expectedVersion: 3 });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.requests).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderDetailQueryKey(TARGET),
    });
  });

  it('refetches the detail even when the server refuses the step', async () => {
    const api = createFakeApi(() => errorResponse(409, 'order_version_conflict'));
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = await renderHook(() => useOrderStep(TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await act(async () => {
      result.current.mutate({ id: 'pack', expectedVersion: 3 });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderDetailQueryKey(TARGET),
    });
  });

  it('never retries a step automatically, even when the app client is set to retry mutations', async () => {
    const api = createFakeApi(() => errorResponse(500, 'internal'));
    const retryingClient = new QueryClient({
      defaultOptions: { mutations: { retry: 3, gcTime: 0 }, queries: { gcTime: 0 } },
    });
    const { result } = await renderHook(() => useOrderStep(TARGET), {
      wrapper: createApiWrapper(api, retryingClient),
    });

    await act(async () => {
      result.current.mutate({ id: 'cancel', expectedVersion: 3 });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(api.requests).toHaveLength(1);
  });
});
