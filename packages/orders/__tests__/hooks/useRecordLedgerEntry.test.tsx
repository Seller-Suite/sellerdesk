import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { orderDetailQueryKey, paymentHistoryQueryKey } from '../../src/hooks/orderQueryKeys';
import { useRecordLedgerEntry } from '../../src/hooks/useRecordLedgerEntry';
import {
  createApiWrapper,
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
} from '../utils/fakeApi';
import { LEDGER_RESULT, buildOrderTarget } from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const SUBMISSION = {
  body: { amountMinor: 50000, method: 'upi' as const },
  idempotencyKey: 'key-payment-1',
};

describe('useRecordLedgerEntry', () => {
  it('sends the payment with the submission key and refetches the detail once recorded', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = await renderHook(() => useRecordLedgerEntry('payment', TARGET), {
      wrapper: createApiWrapper(api, queryClient),
    });

    await act(async () => {
      result.current.mutate(SUBMISSION);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.requests[0]).toMatchObject({
      path: expect.stringMatching(/\/payments$/),
      idempotencyKey: 'key-payment-1',
    });
    expect(result.current.data?.entry.id).toBe(LEDGER_RESULT.entry.id);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: orderDetailQueryKey(TARGET),
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: paymentHistoryQueryKey(TARGET) });
  });

  it('routes a refund to the refunds endpoint', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));
    const { result } = await renderHook(() => useRecordLedgerEntry('refund', TARGET), {
      wrapper: createApiWrapper(api),
    });

    await act(async () => {
      result.current.mutate(SUBMISSION);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.requests[0]?.path).toMatch(/\/refunds$/);
  });

  it('refetches the detail and reports the failure without retrying', async () => {
    const api = createFakeApi(() => errorResponse(422, 'validation_failed', 'Too high.'));
    const retryingClient = new QueryClient({
      defaultOptions: { mutations: { retry: 3, gcTime: 0 }, queries: { gcTime: 0 } },
    });
    const invalidate = jest.spyOn(retryingClient, 'invalidateQueries');
    const { result } = await renderHook(() => useRecordLedgerEntry('payment', TARGET), {
      wrapper: createApiWrapper(api, retryingClient),
    });

    await act(async () => {
      result.current.mutate(SUBMISSION);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(api.requests).toHaveLength(1);
    expect(invalidate).toHaveBeenCalled();
  });
});
