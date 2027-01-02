import { act, screen, waitFor } from '@testing-library/react-native';
import type { ReturnPositionResponse } from '@repo/contracts';

import { ReadOnlyReturnPosition } from '../../src/components/returnPositionReadOnly';
import { OrderDetailScreen } from '../../src/screens/orderDetailScreen';
import {
  createOrderLedgerRecovery,
  OrderDirectoryOpeningProvider,
} from '../../src/hooks/ledgerRecovery';
import type { OrderDetailReadProof } from '../../src/hooks/useOrderDetail';
import {
  buildOrderDetail,
  buildOrderTarget,
  LINE_ID,
  ORDER_ID,
  USER_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';
import { createFakeApi, renderWithApi } from '../utils/fakeApi';

const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const target = buildOrderTarget();
const order = buildOrderDetail({
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
});
const open: ReturnPositionResponse = {
  orderId: ORDER_ID,
  orderVersion: order.version,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [
    { orderItemId: LINE_ID, orderedQuantity: 2, deductedQuantity: 2, restockedQuantity: null },
  ],
};
function reply(position: unknown = open) {
  return Response.json(
    { workspaceId: WORKSPACE_ID, userId: USER_ID, memberId, position },
    { headers: { 'cache-control': 'private, no-store' } }
  );
}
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
function fixture() {
  let live = true;
  let respond = () => Promise.resolve(reply());
  const recovery = createOrderLedgerRecovery();
  const refusal = jest.fn();
  const listeners = new Set<() => void>();
  const proof: OrderDetailReadProof = {
    isCurrent: () => live && recovery.refusal(target) === null,
    subscribe(notify) {
      listeners.add(notify);
      const off = recovery.subscribe(notify);
      return () => {
        listeners.delete(notify);
        off();
      };
    },
    matchesDraft: () => false,
  };
  const api = createFakeApi((request) => {
    expect(request.method).toBe('POST');
    expect(request.path).toContain('/return-position/actor-bound');
    expect(request.body).toEqual({ expectedMemberId: memberId, expectedUserId: USER_ID });
    return respond();
  });
  async function mount() {
    return renderWithApi(
      <OrderDirectoryOpeningProvider
        recovery={recovery}
        memberId={memberId}
        isCurrent={proof.isCurrent}
        onReadRefusal={refusal}
      >
        <ReadOnlyReturnPosition order={order} target={target} proof={proof} />
      </OrderDirectoryOpeningProvider>,
      api
    );
  }
  return {
    api,
    refusal,
    mount,
    setReply: (next: () => Promise<Response>) => {
      respond = next;
    },
    retire: () => {
      live = false;
      listeners.forEach((notify) => notify());
    },
  };
}
beforeEach(() => mockButtons.clear());
it.each([
  [open, 'No restock recorded'],
  [
    { ...open, restockOpen: false, lines: [{ ...open.lines[0], restockedQuantity: 1 }] },
    '1 of 2 back on the shelf',
  ],
  [
    {
      ...open,
      ledger: 'not_deducted',
      restockOpen: false,
      lines: [{ ...open.lines[0], deductedQuantity: 0 }],
    },
    'Nothing shipped',
  ],
  [
    {
      ...open,
      ledger: 'inconsistent',
      restockOpen: false,
      lines: [{ ...open.lines[0], deductedQuantity: 0 }],
    },
    'does not match its lines',
  ],
])('shows only trusted read-only stock figures and no writer (%#)', async (position, label) => {
  const f = fixture();
  f.setReply(async () => reply(position));
  await f.mount();
  await screen.findByTestId('return-stock-read-only');
  expect(screen.getByText(new RegExp(String(label)))).toBeOnTheScreen();
  expect(screen.queryByTestId('restock-form')).toBeNull();
  expect(f.api.requests).toHaveLength(1);
});
it.each([
  { ...open, orderVersion: 999 },
  { ...open, status: 'cancelled' },
  { ...open, fulfilmentStatus: 'rto' },
  { ...open, returnStatus: 'closed' },
  { ...open, lines: [...open.lines, ...open.lines] },
  { ...open, lines: [{ ...open.lines[0], orderItemId: ORDER_ID }] },
  { ...open, lines: [{ ...open.lines[0], orderedQuantity: 3 }] },
  { ...open, lines: [{ ...open.lines[0], deductedQuantity: 1 }] },
  { ...open, lines: [{ ...open.lines[0], restockedQuantity: 3 }] },
  { ...open, ledger: 'not_deducted' },
  { ...open, restockOpen: false },
])('refuses inconsistent order projection (%#)', async (position) => {
  const f = fixture();
  f.setReply(async () => reply(position));
  await f.mount();
  await screen.findByTestId('return-stock-error');
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
});
it('refresh replaces the exact request and hides prior figures; retained retry fails after proof retirement', async () => {
  const f = fixture();
  await f.mount();
  await screen.findByTestId('return-stock-read-only');
  const old = mockButtons.get('Refresh stock record')!;
  let release!: (v: Response) => void;
  f.setReply(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  await act(async () => {
    old();
    old();
  });
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
  expect(f.api.requests).toHaveLength(2);
  await act(async () => release(Response.json({}, { status: 500 })));
  await screen.findByTestId('return-stock-error');
  const retry = mockButtons.get('Retry stock record')!;
  expect(retry).toBeDefined();
  await act(async () => {
    f.retire();
    retry();
  });
  expect(f.api.requests).toHaveLength(2);
  expect(screen.queryByTestId('return-stock-error')).toBeNull();
});
it('concrete refusal retires captured parent and never leaks raw error', async () => {
  const f = fixture();
  f.setReply(async () => Response.json({ error: { message: 'PRIVATE' } }, { status: 403 }));
  await f.mount();
  await waitFor(() => expect(f.refusal).toHaveBeenCalledWith(403));
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
  expect(screen.queryByText('PRIVATE')).toBeNull();
});

it('mounts the actual canonical order detail slot even if legacy write flag is supplied; never mounts writer', async () => {
  const recovery = createOrderLedgerRecovery();
  const api = createFakeApi((request) => {
    if (request.path.endsWith('/return-position/actor-bound')) return reply();
    if (request.path.endsWith('/orders/' + ORDER_ID) && request.method === 'GET')
      return Response.json({ order });
    throw new Error('Unexpected request');
  });
  await renderWithApi(
    <OrderDirectoryOpeningProvider
      recovery={recovery}
      memberId={memberId}
      isCurrent={() => true}
      onReadRefusal={jest.fn()}
    >
      <OrderDetailScreen
        orderId={ORDER_ID}
        workspace={target}
        returnPositionReadOnly
        returnStockEnabled
      />
    </OrderDirectoryOpeningProvider>,
    api
  );
  await screen.findByTestId('return-stock-read-only');
  expect(screen.queryByTestId('restock-form')).toBeNull();
  expect(api.requests.map((request) => request.method)).toEqual(['GET', 'POST']);
});

it('without canonical directory opening the read-only slot cannot use legacy read or mount restock writer', async () => {
  const api = createFakeApi((request) => {
    expect(request.method).toBe('GET');
    expect(request.path.endsWith('/orders/' + ORDER_ID)).toBe(true);
    return Response.json({ order });
  });
  await renderWithApi(
    <OrderDetailScreen
      orderId={ORDER_ID}
      workspace={target}
      returnPositionReadOnly
      returnStockEnabled
    />,
    api
  );
  await screen.findByTestId('return-stock-not-available');
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
  expect(screen.queryByTestId('restock-form')).toBeNull();
  expect(api.requests).toHaveLength(1);
});
