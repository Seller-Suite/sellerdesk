import { act, renderHook, waitFor } from '@testing-library/react-native';

import type { OrderTarget } from '../../src/api/orderRequests';
import type { ReturnPositionResponse } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';

import { orderDetailQueryKey, returnPositionQueryKey } from '../../src/hooks/orderQueryKeys';
import { useOrderStep } from '../../src/hooks/useOrderStep';
import { useRecordLedgerEntry } from '../../src/hooks/useRecordLedgerEntry';
import { useRestockReturn } from '../../src/hooks/useRestockReturn';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  jsonResponse,
} from '../utils/fakeApi';
import {
  buildOrderTarget,
  buildPublicOrder,
  buildRestockResult,
  buildReturnPosition,
  LEDGER_RESULT,
  LINE_ID,
  SECOND_USER_ID,
  SECOND_WORKSPACE_ID,
} from '../utils/orderFixtures';

/** The three mutation hooks, each with a way to send one request and the success body its endpoint returns. */
const MUTATIONS = [
  {
    name: 'useOrderStep',
    useUnderTest: (target: OrderTarget) => {
      const mutation = useOrderStep(target);
      return { send: () => mutation.mutate({ id: 'pack', expectedVersion: 3 }), mutation };
    },
    response: () => jsonResponse({ order: buildPublicOrder({ fulfilmentStatus: 'packed' }) }),
  },
  {
    name: 'useRecordLedgerEntry',
    useUnderTest: (target: OrderTarget) => {
      const mutation = useRecordLedgerEntry('payment', target);
      return {
        send: () =>
          mutation.mutate({
            body: { amountMinor: 50000, method: 'upi' },
            idempotencyKey: 'key-scope-1',
          }),
        mutation,
      };
    },
    response: () => jsonResponse(LEDGER_RESULT, 201),
  },
  {
    name: 'useRestockReturn',
    useUnderTest: (target: OrderTarget) => {
      const queryClient = useQueryClient();
      const key = returnPositionQueryKey(target);
      const mutation = useRestockReturn(target, {
        isLive: () => true,
        verifiedPosition: () => queryClient.getQueryData<ReturnPositionResponse>(key) ?? null,
        check: () => null,
      });
      return {
        send: () => {
          // The record would have verified the position afresh; seed it so the guard can vouch for it.
          queryClient.setQueryDefaults(key, { gcTime: Infinity });
          queryClient.setQueryData(key, buildReturnPosition());
          mutation.mutate([{ orderItemId: LINE_ID, quantity: 1 }]);
        },
        mutation,
      };
    },
    response: () => jsonResponse(buildRestockResult(1)),
  },
] as const;

describe.each(MUTATIONS)('$name scope guard', ({ useUnderTest, response }) => {
  it.each([
    ['a missing user', { userId: '' }],
    ['a missing workspace', { workspaceId: '' }],
    ['a missing order', { orderId: '' }],
    ['no read permission', { permissions: [] }],
  ] as const)('sends nothing with %s', async (_name, overrides) => {
    const api = createFakeApi(response);
    const target = buildOrderTarget(overrides);
    const { result } = await renderHook(() => useUnderTest(target), {
      wrapper: createApiWrapper(api),
    });

    await act(async () => {
      result.current.send();
    });

    await waitFor(() => expect(result.current.mutation.isError).toBe(true));
    expect(api.requests).toHaveLength(0);
  });

  it.each([
    ['user', { userId: SECOND_USER_ID }],
    ['workspace', { workspaceId: SECOND_WORKSPACE_ID }],
    ['permissions', { permissions: ['orders.read'] }],
  ] as const)(
    'leaves the cache alone when the answer arrives after %s changed',
    async (_scope, override) => {
      let release: (value: Response) => void = () => undefined;
      const api = createFakeApi(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          })
      );
      const queryClient = createTestQueryClient();
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      let target = buildOrderTarget();
      const { result, rerender } = await renderHook(() => useUnderTest(target), {
        wrapper: createApiWrapper(api, queryClient),
      });
      await act(async () => {
        result.current.send();
      });
      await waitFor(() => expect(api.requests).toHaveLength(1));

      target = buildOrderTarget(override);
      await rerender({});
      await act(async () => {
        release(response());
        await Promise.resolve();
      });

      await waitFor(() => expect(result.current.mutation.isPending).toBe(false));
      expect(invalidate).not.toHaveBeenCalled();
    }
  );

  it('does not refresh a cache after the originating screen unmounts', async () => {
    let release: (value: Response) => void = () => undefined;
    const api = createFakeApi(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        })
    );
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result, unmount } = await renderHook(() => useUnderTest(buildOrderTarget()), {
      wrapper: createApiWrapper(api, queryClient),
    });
    await act(async () => {
      result.current.send();
    });
    await waitFor(() => expect(api.requests).toHaveLength(1));
    await unmount();
    await act(async () => {
      release(response());
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('refetches the order when the answer arrives under the scope that sent it', async () => {
    const api = createFakeApi(response);
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const target = buildOrderTarget();
    const { result } = await renderHook(() => useUnderTest(target), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await act(async () => {
      result.current.send();
    });

    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: orderDetailQueryKey(target) });
  });
});
