import { ApiClientProvider } from '@repo/api-client';
import { useIsWideLayout } from '@repo/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { OrderDetailScreen } from '../../src/screens/orderDetailScreen';
import {
  ORDER_DETAIL_STRINGS,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
} from '../../src/constants';
import type { OrderWorkspaceScope } from '../../src/types';
import {
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
  renderWithApi,
  type FakeRequest,
} from '../utils/fakeApi';
import {
  buildOrderDetail,
  FULL_ORDER_PERMISSIONS,
  ORDER_ID,
  SECOND_USER_ID,
  USER_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return { ...actual, useIsWideLayout: jest.fn(() => false) };
});

const mockedUseIsWideLayout = jest.mocked(useIsWideLayout);
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const WORKSPACE: OrderWorkspaceScope = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: FULL_ORDER_PERMISSIONS,
};

/** Answers a read with the order and a step with a version conflict, so a refused step can be followed by a reload. */
function readOrderThenRefuseSteps(getFails: () => boolean) {
  return (request: FakeRequest) => {
    if (request.method === 'GET') {
      if (getFails()) {
        throw new TypeError('Network request failed');
      }
      return jsonResponse({ order: buildOrderDetail() });
    }
    return errorResponse(409, 'order_version_conflict');
  };
}

describe('OrderDetailScreen', () => {
  beforeEach(() => {
    mockedUseIsWideLayout.mockReturnValue(false);
  });

  it('shows a loading placeholder while the order is read', async () => {
    const api = createFakeApi(() => new Promise<Response>(() => undefined));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    expect(screen.getByTestId('order-detail-loading')).toBeOnTheScreen();
  });

  it('shows the order header, its state, the totals and each section once read', async () => {
    const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    await waitFor(() => expect(screen.getByTestId('order-detail-screen')).toBeOnTheScreen());
    expect(api.requests[0]).toMatchObject({ method: 'GET', path: BASE_PATH });
    expect(screen.getByText(/ORD-000123/)).toBeOnTheScreen();
    expect(screen.getByTestId('badge-status')).toHaveTextContent(ORDER_STATUS_LABELS.processing);
    expect(screen.getByTestId('badge-payment')).toHaveTextContent(PAYMENT_STATUS_LABELS.unpaid);
    expect(screen.getByTestId('payment-remaining')).toHaveTextContent(/₹1,107\.90$/);
    expect(screen.getByTestId('order-totals')).toHaveTextContent(/₹1,107\.90/);
    expect(screen.getByTestId('order-items')).toBeOnTheScreen();
    expect(screen.getByTestId('order-customer')).toBeOnTheScreen();
    expect(screen.getByTestId('order-actions')).toBeOnTheScreen();
    expect(screen.getByTestId('order-state-summary')).toBeOnTheScreen();
  });

  it('lays out the sections in two columns on a wide screen', async () => {
    mockedUseIsWideLayout.mockReturnValue(true);
    const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    await waitFor(() => expect(screen.getByTestId('order-actions')).toBeOnTheScreen());
    expect(screen.getByTestId('order-payment')).toBeOnTheScreen();
    expect(screen.getByTestId('order-items')).toBeOnTheScreen();
  });

  it('shows a not-found message with a way back to the list', async () => {
    const api = createFakeApi(() => errorResponse(404, 'not_found', 'Missing.'));
    const onBack = jest.fn();

    await renderWithApi(
      <OrderDetailScreen onBack={onBack} orderId={ORDER_ID} workspace={WORKSPACE} />,
      api
    );

    await waitFor(() => expect(screen.getByTestId('order-detail-read-error')).toBeOnTheScreen());
    expect(screen.getByText(ORDER_DETAIL_STRINGS.notFoundTitle)).toBeOnTheScreen();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.notFoundBody)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.backLabel));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('explains that the member may not view the order, without a retry', async () => {
    const api = createFakeApi(() => errorResponse(403, 'forbidden', 'No.'));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
    );
    expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenBody)).toBeOnTheScreen();
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.retryLabel)).toBeNull();
  });

  it('offers a retry when the read fails on the connection, and reads again when pressed', async () => {
    let attempt = 0;
    const api = createFakeApi(() => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError('Network request failed');
      }
      return jsonResponse({ order: buildOrderDetail() });
    });

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.loadErrorTitle)).toBeOnTheScreen()
    );
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));

    await waitFor(() => expect(screen.getByTestId('order-detail-screen')).toBeOnTheScreen());
    expect(api.requests).toHaveLength(2);
  });

  it('keeps the order on screen and says the refresh failed when a reload cannot reach the server', async () => {
    let getFails = false;
    const api = createFakeApi(readOrderThenRefuseSteps(() => getFails));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);
    await waitFor(() => expect(screen.getByTestId('order-actions')).toBeOnTheScreen());

    await fireEvent.press(screen.getByTestId('order-action-pack'));
    await waitFor(() => expect(screen.getByTestId('order-action-error')).toBeOnTheScreen());

    getFails = true;
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.reloadLabel));

    await waitFor(() => expect(screen.getByTestId('order-refresh-error')).toBeOnTheScreen());
    expect(screen.getByTestId('order-detail-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('order-items')).toBeOnTheScreen();
  });

  describe('access that is lost or changed', () => {
    /** Renders the screen under providers that can be re-rendered with another scope, keeping one query client. */
    async function renderReplaceable(
      api: ReturnType<typeof createFakeApi>,
      onAccessLost?: () => void
    ) {
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
      const wrap = (workspace: OrderWorkspaceScope): ReactElement => (
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={api.client}>
            <OrderDetailScreen
              onAccessLost={onAccessLost}
              orderId={ORDER_ID}
              workspace={workspace}
            />
          </ApiClientProvider>
        </QueryClientProvider>
      );
      const rendered = await render(wrap(WORKSPACE));
      return {
        ...rendered,
        queryClient,
        switchTo: (next: OrderWorkspaceScope) => rendered.rerender(wrap(next)),
      };
    }

    it.each([
      [403, 'forbidden', ORDER_DETAIL_STRINGS.forbiddenTitle],
      [404, 'not_found', ORDER_DETAIL_STRINGS.notFoundTitle],
      [401, 'unauthorized', ORDER_DETAIL_STRINGS.loadErrorTitle],
    ])(
      'removes the order and its steps from the screen when a reload answers %i',
      async (status, code, title) => {
        let refuse = false;
        const api = createFakeApi(() =>
          refuse
            ? errorResponse(status, code, 'Refused.')
            : jsonResponse({ order: buildOrderDetail() })
        );
        const onAccessLost = jest.fn();
        const view = await renderReplaceable(api, onAccessLost);
        await waitFor(() => expect(screen.getByTestId('order-actions')).toBeOnTheScreen());

        refuse = true;
        await act(async () => {
          await view.queryClient.invalidateQueries({ queryKey: ['orders'] });
        });

        await waitFor(() => expect(screen.getByText(title)).toBeOnTheScreen());
        expect(screen.queryByTestId('order-actions')).toBeNull();
        expect(screen.queryByTestId('order-items')).toBeNull();
        expect(screen.queryByText(/ORD-000123/)).toBeNull();
        expect(onAccessLost).toHaveBeenCalledTimes(1);
        expect(
          view.queryClient
            .getQueryCache()
            .findAll({ queryKey: ['orders'], type: 'all' })
            .filter((query) => query.state.data !== undefined)
        ).toHaveLength(0);
      }
    );

    it('shows a refusal and sends nothing when the member may not read orders', async () => {
      const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));

      await renderReplaceable(api).then((view) =>
        view.switchTo({ ...WORKSPACE, permissions: ['orders.create'] })
      );

      await waitFor(() =>
        expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
      );
      expect(screen.queryByTestId('order-actions')).toBeNull();
    });

    it('shows nothing of the old order to a role downgrade and reads it again under the new role', async () => {
      const api = createFakeApi(() => jsonResponse({ order: buildOrderDetail() }));
      const view = await renderReplaceable(api);
      await waitFor(() => expect(screen.getByTestId('order-action-pack')).toBeOnTheScreen());

      await view.switchTo({ ...WORKSPACE, permissions: ['orders.read'] });

      await waitFor(() => expect(api.requests).toHaveLength(2));
      await waitFor(() => expect(screen.getByTestId('order-actions')).toBeOnTheScreen());
      expect(screen.getByTestId('order-action-pack')).toBeDisabled();
    });

    it("does not show the previous user's order while the next user's read is pending", async () => {
      let call = 0;
      const api = createFakeApi(() => {
        call += 1;
        return call === 1
          ? jsonResponse({ order: buildOrderDetail() })
          : new Promise<Response>(() => undefined);
      });
      const view = await renderReplaceable(api);
      await waitFor(() => expect(screen.getByTestId('order-actions')).toBeOnTheScreen());

      await view.switchTo({ ...WORKSPACE, userId: SECOND_USER_ID });

      expect(screen.getByTestId('order-detail-loading')).toBeOnTheScreen();
      expect(screen.queryByTestId('order-actions')).toBeNull();
      expect(screen.queryByText(/ORD-000123/)).toBeNull();
    });

    it('clears and closes history when the access scope changes', async () => {
      const api = createFakeApi((request) =>
        request.path.endsWith('/payment-history')
          ? jsonResponse({
              items: [
                {
                  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                  kind: 'payment',
                  amountMinor: 5000,
                  method: 'upi',
                  recordedByMemberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                  recordedAt: '2026-12-01T10:00:00.000Z',
                },
              ],
              nextCursor: null,
            })
          : jsonResponse({ order: buildOrderDetail() })
      );
      const view = await renderReplaceable(api);
      await waitFor(() => expect(screen.getByText('View payment history')).toBeOnTheScreen());
      await fireEvent.press(screen.getByText('View payment history'));
      await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
      await view.switchTo({ ...WORKSPACE, userId: SECOND_USER_ID });
      await waitFor(() => expect(screen.getByText('View payment history')).toBeOnTheScreen());
      expect(screen.queryByTestId('payment-history')).toBeNull();
      expect(
        view.queryClient.getQueryCache().findAll({ queryKey: ['orders', 'payment-history'] })
      ).toHaveLength(0);
      expect(
        api.requests.filter((request) => request.path.endsWith('/payment-history'))
      ).toHaveLength(1);
    });

    it('shows nothing from an earlier session after a reload on a fresh client that is refused', async () => {
      const api = createFakeApi(() => errorResponse(403, 'forbidden', 'No.'));

      await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

      await waitFor(() =>
        expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
      );
      expect(screen.queryByTestId('order-items')).toBeNull();
    });
  });
});

describe('payment history on the actual order detail', () => {
  const first = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    kind: 'payment',
    amountMinor: 5000,
    method: 'upi',
    recordedByMemberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    recordedAt: '2026-12-01T10:00:00.000Z',
  };
  const second = {
    ...first,
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    kind: 'refund',
    amountMinor: 1000,
    method: 'cash',
  };

  it('fetches history only on demand, shows actual entries and loads the next page', async () => {
    let pages = 0;
    const api = createFakeApi((request) => {
      if (request.path.endsWith('/payment-history')) {
        return jsonResponse(
          ++pages === 1
            ? { items: [first], nextCursor: first.id }
            : { items: [second], nextCursor: null }
        );
      }
      return jsonResponse({ order: buildOrderDetail() });
    });
    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);
    await waitFor(() => expect(screen.getByText('View payment history')).toBeOnTheScreen());
    expect(pages).toBe(0);
    await fireEvent.press(screen.getByText('View payment history'));
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
    expect(screen.getByTestId('payment-history')).toHaveTextContent(/₹50\.00/);
    await fireEvent.press(screen.getByText('Load more entries'));
    await waitFor(() => expect(screen.getByText('Refund · Cash')).toBeOnTheScreen());
    expect(screen.getByTestId('payment-history')).toHaveTextContent(/₹10\.00/);
    expect(pages).toBe(2);
    expect(screen.queryByText('Load more entries')).toBeNull();
    await fireEvent.press(screen.getByText('Hide payment history'));
    expect(screen.queryByTestId('payment-history')).toBeNull();
  });

  it('does not confuse a failed read with an empty ledger and safely retries', async () => {
    let calls = 0;
    const api = createFakeApi((request) => {
      if (request.path.endsWith('/payment-history')) {
        if (++calls === 1) throw new TypeError('Network request failed');
        return jsonResponse({ items: [], nextCursor: null });
      }
      return jsonResponse({ order: buildOrderDetail() });
    });
    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);
    await waitFor(() => expect(screen.getByText('View payment history')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText('View payment history'));
    await waitFor(() => expect(screen.getByTestId('payment-history-error')).toBeOnTheScreen());
    expect(screen.queryByText('No payments or refunds recorded.')).toBeNull();
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));
    await waitFor(() =>
      expect(screen.getByText('No payments or refunds recorded.')).toBeOnTheScreen()
    );
  });

  it('hides the entire stale order when a history read proves access was lost', async () => {
    let pages = 0;
    const api = createFakeApi((request) => {
      if (request.path.endsWith('/payment-history')) {
        return ++pages === 1
          ? jsonResponse({ items: [first], nextCursor: first.id })
          : errorResponse(403, 'forbidden');
      }
      return jsonResponse({ order: buildOrderDetail() });
    });
    const lost = jest.fn();
    const view = await renderWithApi(
      <OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} onAccessLost={lost} />,
      api
    );
    await waitFor(() => expect(screen.getByText('View payment history')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText('View payment history'));
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText('Load more entries'));
    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
    );
    expect(screen.queryByTestId('payment-history')).toBeNull();
    expect(screen.queryByTestId('order-payment')).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(
      view.queryClient
        .getQueryCache()
        .findAll({ queryKey: ['orders'] })
        .filter((query) => query.state.data !== undefined)
    ).toHaveLength(0);
  });
});
