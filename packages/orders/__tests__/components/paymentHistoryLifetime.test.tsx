import { createApiClient } from '@repo/api-client';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { PaymentCard } from '../../src/components/paymentCard';
import { PAYMENT_HISTORY_STRINGS } from '../../src/constants';
import {
  createOrderLedgerRecovery,
  OrderDirectoryOpeningProvider,
} from '../../src/hooks/ledgerRecovery';
import { createFakeApi, errorResponse, jsonResponse, renderWithApi } from '../utils/fakeApi';
import { buildOrderDetail, buildOrderTarget } from '../utils/orderFixtures';

const mockButtons = new Map<string, () => unknown>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockButtons.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});

const memberId = '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1';
const entry = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'payment',
  amountMinor: 10000,
  method: 'upi',
  recordedByMemberId: memberId,
  recordedAt: '2026-12-02T11:00:00.000Z',
};
beforeEach(() => mockButtons.clear());

it.each(['retry', 'page'] as const)(
  'does not dispatch a retained history %s after actual panel hide while canonical order route remains current',
  async (kind) => {
    const target = buildOrderTarget({ permissions: ['orders.read'] });
    let readCount = 0;
    const api = createFakeApi((request) => {
      expect(request.method).toBe('GET');
      expect(request.path).toMatch(/\/payment-history$/);
      readCount++;
      if (kind === 'retry' && readCount === 1)
        return errorResponse(500, 'internal_error', 'Synthetic failure.');
      return jsonResponse({ items: [entry], nextCursor: kind === 'page' ? entry.id : null });
    });
    const recovery = createOrderLedgerRecovery();
    await renderWithApi(
      <OrderDirectoryOpeningProvider
        recovery={recovery}
        memberId={memberId}
        isCurrent={() => true}
        onReadRefusal={jest.fn()}
      >
        <PaymentCard order={buildOrderDetail()} target={target} permissions={target.permissions} />
      </OrderDirectoryOpeningProvider>,
      api
    );
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    const label = kind === 'retry' ? 'Try again' : PAYMENT_HISTORY_STRINGS.loadMore;
    await screen.findByRole('button', { name: label });
    const old = mockButtons.get(label)!;
    expect(old).toBeDefined();
    expect(api.requests).toHaveLength(1);
    const hide = mockButtons.get(PAYMENT_HISTORY_STRINGS.hide)!;
    // The original child request lease must be retired before the close render commits.
    await act(async () => {
      hide();
      old();
    });
    expect(screen.queryByTestId('payment-history')).toBeNull();
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await act(async () => old());
    expect(api.requests).toHaveLength(1);
    // A fresh, explicitly opened panel remains usable after the retained callback is refused.
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    await waitFor(() => expect(api.requests.length).toBeGreaterThan(1));
    expect(screen.getByTestId('payment-history')).toBeOnTheScreen();
    const count = api.requests.length;
    await act(async () => old());
    expect(api.requests).toHaveLength(count);
  }
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('Hide retires the exact child before held native credentials can dispatch', async () => {
  const target = buildOrderTarget({ permissions: ['orders.read'] });
  const cookie = deferred<string>();
  const getCookie = jest.fn(async () => 'TEST=fresh');
  getCookie.mockImplementationOnce(() => cookie.promise);
  const fetchMock = jest.fn(async () => jsonResponse({ items: [entry], nextCursor: null }));
  const client = createApiClient('https://synthetic-history.invalid', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie },
  });
  const recovery = createOrderLedgerRecovery();
  const { queryClient } = await renderWithApi(
    <OrderDirectoryOpeningProvider
      recovery={recovery}
      memberId={memberId}
      isCurrent={() => true}
      onReadRefusal={jest.fn()}
    >
      <PaymentCard order={buildOrderDetail()} target={target} permissions={target.permissions} />
    </OrderDirectoryOpeningProvider>,
    { client, requests: [] }
  );
  await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
  await waitFor(() => expect(getCookie).toHaveBeenCalledTimes(1));
  const hide = mockButtons.get(PAYMENT_HISTORY_STRINGS.hide)!;
  await act(async () => {
    hide();
    cookie.resolve('TEST=retired');
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(queryClient.getQueriesData({ queryKey: ['orders', 'payment-history'] })).toHaveLength(0);
  await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
  await screen.findByText('Payment · UPI');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('same canonical order visit latches a concrete late refusal after Hide without its body or cache', async () => {
  const target = buildOrderTarget({ permissions: ['orders.read'] });
  const held = deferred<Response>();
  const response = errorResponse(403, 'forbidden', 'PRIVATE TEST-ONLY');
  const decode = jest.spyOn(response, 'json');
  const fetchMock = jest.fn(() => held.promise);
  const client = createApiClient('https://synthetic-history.invalid', { fetch: fetchMock });
  const recovery = createOrderLedgerRecovery();
  const report = jest.fn();
  const { queryClient } = await renderWithApi(
    <OrderDirectoryOpeningProvider
      recovery={recovery}
      memberId={memberId}
      isCurrent={() => true}
      onReadRefusal={report}
    >
      <PaymentCard order={buildOrderDetail()} target={target} permissions={target.permissions} />
    </OrderDirectoryOpeningProvider>,
    { client, requests: [] }
  );
  await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await act(async () => {
    mockButtons.get(PAYMENT_HISTORY_STRINGS.hide)!();
    held.resolve(response);
  });
  await waitFor(() => expect(report).toHaveBeenCalledWith(403));
  expect(recovery.refusal(target)).toMatchObject({
    status: 403,
    code: 'unknown_error',
    message: 'Request failed',
  });
  expect(decode).not.toHaveBeenCalled();
  expect(queryClient.getQueriesData({ queryKey: ['orders', 'payment-history'] })).toHaveLength(0);
  await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('PRIVATE TEST-ONLY')).toBeNull();
});

it.each(['page', 'held-cookie'] as const)(
  'the actual canonical target refusal protects a reopened child before commit: %s',
  async (kind) => {
    const target = buildOrderTarget({ permissions: ['orders.read'] });
    const first = deferred<Response>();
    const cookie = deferred<string>();
    const getCookie = jest.fn(async () => 'TEST=current');
    if (kind === 'held-cookie') {
      getCookie.mockImplementationOnce(async () => 'TEST=first');
      getCookie.mockImplementationOnce(() => cookie.promise);
    }
    const fetchMock = jest.fn(async () => jsonResponse({ items: [entry], nextCursor: entry.id }));
    fetchMock.mockImplementationOnce(() => first.promise);
    const client = createApiClient('https://synthetic-history.invalid', {
      fetch: fetchMock,
      auth: { usesBrowserCookies: false, getCookie },
    });
    const recovery = createOrderLedgerRecovery();
    let retained: (() => unknown) | undefined;
    const report = jest.fn((status: number) => {
      if (status !== 404) return;
      // reportRefusal latched the exact target synchronously, before this callback.
      // The canonical provider's own privateCurrent predicate must veto either action.
      retained?.();
      cookie.resolve('TEST=retired');
    });
    const { queryClient } = await renderWithApi(
      <OrderDirectoryOpeningProvider
        recovery={recovery}
        memberId={memberId}
        isCurrent={() => recovery.refusal(target) === null}
        onReadRefusal={report}
      >
        <PaymentCard order={buildOrderDetail()} target={target} permissions={target.permissions} />
      </OrderDirectoryOpeningProvider>,
      { client, requests: [] }
    );
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.hide));
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    if (kind === 'page') {
      await screen.findByRole('button', { name: PAYMENT_HISTORY_STRINGS.loadMore });
      retained = mockButtons.get(PAYMENT_HISTORY_STRINGS.loadMore);
      expect(retained).toBeDefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } else {
      await waitFor(() => expect(getCookie).toHaveBeenCalledTimes(2));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    const response = errorResponse(404, 'not_found', 'PRIVATE TEST-ONLY');
    const decode = jest.spyOn(response, 'json');
    await act(async () => first.resolve(response));
    await waitFor(() => expect(report).toHaveBeenCalledWith(404));
    expect(fetchMock).toHaveBeenCalledTimes(kind === 'page' ? 2 : 1);
    expect(recovery.refusal(target)).toMatchObject({ status: 404, code: 'unknown_error' });
    expect(decode).not.toHaveBeenCalled();
    expect(screen.queryByTestId('payment-history')).toBeNull();
    // The target refusal is local, not a blanket denial of another order.
    expect(
      recovery.refusal({ ...target, orderId: '33333333-3333-4333-8333-333333333333' })
    ).toBeNull();
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.hide));
    expect(queryClient.getQueriesData({ queryKey: ['orders', 'payment-history'] })).toHaveLength(0);
  }
);
