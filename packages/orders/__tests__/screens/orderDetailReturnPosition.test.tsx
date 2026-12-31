import { useIsWideLayout } from '@repo/ui';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { ORDER_DETAIL_STRINGS } from '../../src/constants';
import { OrderDetailScreen } from '../../src/screens/orderDetailScreen';
import type { OrderWorkspaceScope } from '../../src/types';
import {
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
  renderWithApi,
} from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildRestockResult,
  buildReturnPosition,
  buildReturnPositionLine,
  FULL_ORDER_PERMISSIONS,
  LINE_ID,
  ORDER_ID,
  USER_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return { ...actual, useIsWideLayout: jest.fn(() => false) };
});

const WORKSPACE: OrderWorkspaceScope = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: FULL_ORDER_PERMISSIONS,
};
const RETURNED = buildOrderDetail({
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
});
const OPEN = buildReturnPosition({
  lines: [buildReturnPositionLine({ orderItemId: LINE_ID, deductedQuantity: 2 })],
});

/** Counts the cached order reads that still hold data, which must be none once access is lost. */
function countCachedOrderData(queryClient: ReturnType<typeof createTestQueryClient>): number {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: ['orders'] })
    .filter((query) => query.state.data !== undefined).length;
}

describe('return position on the actual order detail', () => {
  beforeEach(() => {
    jest.mocked(useIsWideLayout).mockReturnValue(false);
  });

  it.each([401, 403, 404])(
    'locks the whole detail on a %s from the return position, clears every private cache and tells the app once',
    async (status) => {
      const api = createFakeApi((request) =>
        request.path.endsWith('/return-position')
          ? errorResponse(status, 'refused', 'Refused.')
          : jsonResponse({ order: RETURNED })
      );
      const lost = jest.fn();
      const view = await renderWithApi(
        <OrderDetailScreen
          orderId={ORDER_ID}
          returnStockEnabled
          workspace={WORKSPACE}
          onAccessLost={lost}
        />,
        api
      );

      await waitFor(() => expect(screen.getByTestId('order-detail-read-error')).toBeOnTheScreen());
      expect(screen.queryByTestId('order-return')).toBeNull();
      expect(screen.queryByTestId('order-payment')).toBeNull();
      expect(screen.queryByTestId('return-stock-record')).toBeNull();
      expect(lost).toHaveBeenCalledTimes(1);
      expect(countCachedOrderData(view.queryClient)).toBe(0);
    }
  );

  it.each([500, 200])(
    'stays locked when an order read that was already in flight answers %s after the refusal',
    async (lateStatus) => {
      let holdDetail = false;
      let refuseRead = false;
      let detailReads = 0;
      let releaseDetail: (response: Response) => void = () => undefined;
      const api = createFakeApi((request) => {
        if (request.path.endsWith('/return-position')) {
          return refuseRead ? errorResponse(403, 'forbidden') : jsonResponse(OPEN);
        }
        detailReads += 1;
        return holdDetail
          ? new Promise<Response>((resolve) => (releaseDetail = resolve))
          : jsonResponse({ order: RETURNED });
      });
      const lost = jest.fn();
      const view = await renderWithApi(
        <OrderDetailScreen
          orderId={ORDER_ID}
          returnStockEnabled
          workspace={WORKSPACE}
          onAccessLost={lost}
        />,
        api
      );
      await waitFor(() => expect(screen.getByTestId('order-return')).toBeOnTheScreen());

      holdDetail = true;
      const readsBefore = detailReads;
      await act(async () => {
        void view.queryClient.refetchQueries({ queryKey: ['orders', 'detail'] });
      });
      await waitFor(() => expect(detailReads).toBe(readsBefore + 1));

      refuseRead = true;
      await act(async () => {
        void view.queryClient.refetchQueries({ queryKey: ['orders', 'return-position'] });
      });
      await waitFor(() => expect(screen.getByTestId('order-detail-read-error')).toBeOnTheScreen());
      const requestsAtLoss = api.requests.length;

      await act(async () =>
        releaseDetail(
          lateStatus === 200
            ? jsonResponse({ order: RETURNED })
            : errorResponse(lateStatus, 'internal_error', 'Server error.')
        )
      );

      expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen();
      expect(screen.queryByTestId('order-return')).toBeNull();
      expect(screen.queryByTestId('order-refresh-error')).toBeNull();
      expect(api.requests).toHaveLength(requestsAtLoss);
      expect(lost).toHaveBeenCalledTimes(1);
      expect(countCachedOrderData(view.queryClient)).toBe(0);
    }
  );

  it('touches nothing when a restock settles after access was lost elsewhere on the detail', async () => {
    const history = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: 'payment',
      amountMinor: 5000,
      method: 'upi',
      recordedByMemberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      recordedAt: '2026-12-01T10:00:00.000Z',
    };
    let pages = 0;
    let releaseRestock: (response: Response) => void = () => undefined;
    const api = createFakeApi((request) => {
      if (request.method === 'POST') {
        return new Promise<Response>((resolve) => (releaseRestock = resolve));
      }
      if (request.path.endsWith('/payment-history')) {
        return ++pages === 1
          ? jsonResponse({ items: [history], nextCursor: history.id })
          : errorResponse(403, 'forbidden');
      }
      if (request.path.endsWith('/return-position')) return jsonResponse(OPEN);
      return jsonResponse({ order: RETURNED });
    });
    const lost = jest.fn();
    const view = await renderWithApi(
      <OrderDetailScreen
        orderId={ORDER_ID}
        returnStockEnabled
        workspace={WORKSPACE}
        onAccessLost={lost}
      />,
      api
    );
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '1');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    await waitFor(() =>
      expect(api.requests.some((request) => request.method === 'POST')).toBe(true)
    );

    await fireEvent.press(screen.getByText('View payment history'));
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText('Load more entries'));
    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
    );
    const requestsAtLoss = api.requests.length;

    await act(async () => releaseRestock(jsonResponse(buildRestockResult(1))));

    expect(api.requests).toHaveLength(requestsAtLoss);
    expect(screen.queryByTestId('order-return')).toBeNull();
    expect(screen.queryByTestId('restock-recorded')).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(countCachedOrderData(view.queryClient)).toBe(0);
  });

  it('keeps the rest of the detail and reads no stock record where no host turned it on', async () => {
    const api = createFakeApi((request) =>
      request.path.endsWith('/return-position')
        ? jsonResponse(OPEN)
        : jsonResponse({ order: RETURNED })
    );
    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    await waitFor(() => expect(screen.getByTestId('order-return')).toBeOnTheScreen());

    expect(screen.getByTestId('return-stock-not-available')).toBeOnTheScreen();
    expect(screen.getByTestId('return-status')).toBeOnTheScreen();
    expect(screen.getByTestId('order-payment')).toBeOnTheScreen();
    expect(screen.queryByTestId('restock-form')).toBeNull();
    expect(screen.queryByTestId('return-stock-record')).toBeNull();
    expect(
      api.requests.filter((request) => request.path.endsWith('/return-position'))
    ).toHaveLength(0);
  });
});
