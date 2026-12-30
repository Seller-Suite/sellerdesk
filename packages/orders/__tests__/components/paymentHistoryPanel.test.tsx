import { createApiClient } from '@repo/api-client';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { PaymentHistoryPanel } from '../../src/components/paymentHistoryPanel';
import { PAYMENT_HISTORY_PAGE_SIZE, PAYMENT_HISTORY_STRINGS } from '../../src/constants';
import {
  createFakeApi,
  errorResponse,
  jsonResponse,
  renderWithApi,
  TEST_API_BASE_URL,
  type FakeApi,
} from '../utils/fakeApi';
import { ORDER_ID, WORKSPACE_ID, buildOrderTarget } from '../utils/orderFixtures';

const HISTORY_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/payment-history`;
const MEMBER_ID = '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1';

/** One synthetic history entry in the shape the history endpoint returns. */
function historyItem(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    kind: 'payment',
    amountMinor: 10000 * index,
    method: 'upi',
    recordedByMemberId: MEMBER_ID,
    recordedAt: '2026-12-02T11:00:00.000Z',
    ...overrides,
  };
}

/** A fake API that also records each request's query string, which the shared helper does not keep. */
function createQueryRecordingApi(respond: (search: URLSearchParams) => Response) {
  const searches: URLSearchParams[] = [];
  const client = createApiClient(TEST_API_BASE_URL, {
    fetch: async (input) => {
      const { searchParams } = new URL(String(input));
      searches.push(searchParams);
      return respond(searchParams);
    },
  });
  const api: FakeApi = { client, requests: [] };
  return { api, searches };
}

describe('PaymentHistoryPanel', () => {
  it('shows recorded entries as the server returned them, with kind, method, amount and member', async () => {
    const api = createFakeApi(() =>
      jsonResponse({
        items: [
          historyItem(2, { kind: 'refund', method: 'cash', amountMinor: 20000 }),
          historyItem(1, { method: 'cod', amountMinor: 50000 }),
        ],
        nextCursor: null,
      })
    );

    await renderWithApi(<PaymentHistoryPanel target={buildOrderTarget()} />, api);

    await waitFor(() => expect(screen.getByText('Refund · Cash')).toBeOnTheScreen());
    expect(screen.getByText('₹200.00')).toBeOnTheScreen();
    expect(screen.getByText('Payment · Cash on delivery')).toBeOnTheScreen();
    expect(screen.getByText('₹500.00')).toBeOnTheScreen();
    expect(
      screen.getAllByText(new RegExp(`${PAYMENT_HISTORY_STRINGS.member} ${MEMBER_ID.slice(0, 8)}`))
    ).toHaveLength(2);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({ method: 'GET', path: HISTORY_PATH });
  });

  it('shows a loading state, then an empty state when nothing is recorded; it never infers entries', async () => {
    let release: (response: Response) => void = () => undefined;
    const api = createFakeApi(() => new Promise<Response>((resolve) => (release = resolve)));

    await renderWithApi(<PaymentHistoryPanel target={buildOrderTarget()} />, api);
    expect(screen.getByText(PAYMENT_HISTORY_STRINGS.loading)).toBeOnTheScreen();

    release(jsonResponse({ items: [], nextCursor: null }));
    await waitFor(() => expect(screen.getByText(PAYMENT_HISTORY_STRINGS.empty)).toBeOnTheScreen());
    expect(screen.queryByText(PAYMENT_HISTORY_STRINGS.loadMore)).toBeNull();
  });

  it('loads the next page with the cursor the server gave and appends it', async () => {
    const firstCursor = historyItem(2).id;
    const { api, searches } = createQueryRecordingApi((search) =>
      jsonResponse(
        search.has('cursor')
          ? { items: [historyItem(1, { amountMinor: 30000 })], nextCursor: null }
          : { items: [historyItem(2, { amountMinor: 40000 })], nextCursor: firstCursor }
      )
    );

    await renderWithApi(<PaymentHistoryPanel target={buildOrderTarget()} />, api);
    await waitFor(() => expect(screen.getByText('₹400.00')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.loadMore));

    await waitFor(() => expect(screen.getByText('₹300.00')).toBeOnTheScreen());
    expect(screen.getByText('₹400.00')).toBeOnTheScreen();
    expect(screen.queryByText(PAYMENT_HISTORY_STRINGS.loadMore)).toBeNull();
    expect(searches).toHaveLength(2);
    expect(searches[0]?.get('limit')).toBe(String(PAYMENT_HISTORY_PAGE_SIZE));
    expect(searches[0]?.has('cursor')).toBe(false);
    expect(searches[1]?.get('cursor')).toBe(firstCursor);
  });

  it('offers a retry after a failed read and shows the entries once it succeeds', async () => {
    let attempt = 0;
    const api = createFakeApi(() => {
      attempt += 1;
      return attempt === 1
        ? errorResponse(500, 'internal_error', 'Something went wrong.')
        : jsonResponse({ items: [historyItem(1)], nextCursor: null });
    });

    await renderWithApi(<PaymentHistoryPanel target={buildOrderTarget()} />, api);
    await waitFor(() => expect(screen.getByTestId('payment-history-error')).toBeOnTheScreen());
    expect(screen.queryByText(PAYMENT_HISTORY_STRINGS.empty)).toBeNull();

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(screen.getByText('₹100.00')).toBeOnTheScreen());
  });

  it.each([401, 403, 404])(
    'renders nothing and reports lost access on a %s answer',
    async (status) => {
      const onAccessLost = jest.fn();
      const api = createFakeApi(() => errorResponse(status, 'forbidden', 'No access.'));

      await renderWithApi(
        <PaymentHistoryPanel onAccessLost={onAccessLost} target={buildOrderTarget()} />,
        api
      );

      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      expect(onAccessLost.mock.calls[0]?.[0]).toMatchObject({ status });
      expect(screen.queryByTestId('payment-history')).toBeNull();
      expect(screen.queryByTestId('payment-history-error')).toBeNull();
    }
  );

  it('requests nothing and shows nothing without the order read permission', async () => {
    const api = createFakeApi(() => jsonResponse({ items: [], nextCursor: null }));

    await renderWithApi(
      <PaymentHistoryPanel target={buildOrderTarget({ permissions: ['orders.recordPayment'] })} />,
      api
    );

    expect(screen.queryByTestId('payment-history')).toBeNull();
    expect(api.requests).toHaveLength(0);
  });
});
