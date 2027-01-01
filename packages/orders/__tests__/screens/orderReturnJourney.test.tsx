import { useIsWideLayout } from '@repo/ui';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import {
  ORDER_DETAIL_STRINGS,
  ORDER_STEP_SUCCESS_MESSAGES,
  RETURN_POSITION_STRINGS,
} from '../../src/constants';
import { OrderDetailScreen } from '../../src/screens/orderDetailScreen';
import type { OrderWorkspaceScope } from '../../src/types';
import {
  createFakeApi,
  errorResponse,
  jsonResponse,
  renderWithApi,
  type FakeRequest,
} from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildPublicOrder,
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

type ReturnStatus = 'none' | 'requested' | 'approved' | 'rejected' | 'received' | 'closed';

const WORKSPACE: OrderWorkspaceScope = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: FULL_ORDER_PERMISSIONS,
};
const ORDER_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const SHIPPED_QUANTITY = 2;
/** The step endpoint each return button calls, and the return status the server moves to. */
const RETURN_STEPS = {
  requestReturn: { path: `${ORDER_PATH}/return/request`, from: 'none', to: 'requested' },
  approveReturn: { path: `${ORDER_PATH}/return/approve`, from: 'requested', to: 'approved' },
  rejectReturn: { path: `${ORDER_PATH}/return/reject`, from: 'requested', to: 'rejected' },
  receiveReturn: { path: `${ORDER_PATH}/return/receive`, from: 'approved', to: 'received' },
} as const;
const RETURN_TO_ORIGIN_PATH = `${ORDER_PATH}/return-to-origin`;
const RESTOCK_PATH = `${ORDER_PATH}/return/restock`;
const POSITION_PATH = `${ORDER_PATH}/return-position`;

type Parcel = 'delivered' | 'shipped' | 'rto';

type FakeServer = {
  parcel: Parcel;
  returnStatus: ReturnStatus;
  version: number;
  restockedQuantity: number | null;
};

/** A shipped-out, deducted order whose parcel and return are at the server's current states, as the server would read it. */
function buildServerOrder(server: FakeServer) {
  return buildOrderDetail({
    status: server.parcel === 'delivered' ? 'delivered' : 'shipped',
    fulfilmentStatus: server.parcel,
    returnStatus: server.returnStatus,
    version: server.version,
  });
}

/** The return position the server would answer for its current state: restock is open only for a received, unrestocked line. */
function buildServerPosition(server: FakeServer) {
  return buildReturnPosition({
    orderVersion: server.version,
    status: server.parcel === 'delivered' ? 'delivered' : 'shipped',
    fulfilmentStatus: server.parcel,
    returnStatus: server.returnStatus,
    restockOpen: server.returnStatus === 'received' && server.restockedQuantity === null,
    lines: [
      buildReturnPositionLine({
        orderItemId: LINE_ID,
        orderedQuantity: SHIPPED_QUANTITY,
        deductedQuantity: SHIPPED_QUANTITY,
        restockedQuantity: server.restockedQuantity,
      }),
    ],
  });
}

/**
 * A stateful stand-in for the order API: reads answer the current state, a return step applies the same
 * guarded transition the server does (or refuses with the 422 it sends), and a restock is recorded once per line.
 */
function createReturnServer(initial: ReturnStatus = 'none', parcel: Parcel = 'delivered') {
  const server: FakeServer = {
    parcel,
    returnStatus: initial,
    version: 3,
    restockedQuantity: null,
  };
  const respond = (request: FakeRequest): Response => {
    if (request.method === 'GET' && request.path === ORDER_PATH) {
      return jsonResponse({ order: buildServerOrder(server) });
    }
    if (request.method === 'GET' && request.path === POSITION_PATH) {
      return jsonResponse(buildServerPosition(server));
    }
    if (request.method === 'POST' && request.path === RETURN_TO_ORIGIN_PATH) {
      if (server.parcel !== 'shipped') {
        return errorResponse(422, 'validation_failed', 'Refused.', {
          fulfilmentStatus: `A ${server.parcel} parcel cannot be returned to origin.`,
        });
      }
      server.parcel = 'rto';
      server.version += 1;
      return jsonResponse({ order: buildPublicOrder(buildServerOrder(server)) });
    }
    const step = Object.values(RETURN_STEPS).find((candidate) => candidate.path === request.path);
    if (request.method === 'POST' && step) {
      if (server.returnStatus !== step.from) {
        return errorResponse(422, 'validation_failed', 'Refused.', {
          returnStatus: `A return that is ${server.returnStatus} cannot move to ${step.to}.`,
        });
      }
      server.returnStatus = step.to;
      server.version += 1;
      return jsonResponse({ order: buildPublicOrder(buildServerOrder(server)) });
    }
    if (request.method === 'POST' && request.path === RESTOCK_PATH) {
      const { lines } = request.body as { lines: { orderItemId: string; quantity: number }[] };
      server.restockedQuantity = lines[0]?.quantity ?? null;
      return jsonResponse({
        order: buildPublicOrder(buildServerOrder(server)),
        restocked: lines,
      });
    }
    return errorResponse(500, 'unexpected', `Unexpected ${request.method} ${request.path}`);
  };
  return { server, respond };
}

/** The POSTs a fake API received, in order: the writes a seller's presses caused. */
function postsOf(requests: readonly FakeRequest[]): FakeRequest[] {
  return requests.filter((request) => request.method === 'POST');
}

/** Renders the real order detail with the return stock record turned on, as a host that verified it would. */
async function renderJourney(respond: (request: FakeRequest) => Response | Promise<Response>) {
  const api = createFakeApi(respond);
  await renderWithApi(
    <OrderDetailScreen orderId={ORDER_ID} returnStockEnabled workspace={WORKSPACE} />,
    api
  );
  return api;
}

/** Presses a return step and waits for the server-confirmed line that follows it. */
async function pressStep(id: keyof typeof RETURN_STEPS | 'returnToOrigin') {
  await waitFor(() => expect(screen.getByTestId(`order-action-${id}`)).toBeEnabled());
  await fireEvent.press(screen.getByTestId(`order-action-${id}`));
  await waitFor(() =>
    expect(screen.getByTestId('order-action-success')).toHaveTextContent(
      ORDER_STEP_SUCCESS_MESSAGES[id]
    )
  );
}

/** Waits until the return card shows the status the server now holds. */
async function expectReturnStatus(label: string) {
  await waitFor(() =>
    expect(screen.getByTestId('return-status')).toHaveTextContent(new RegExp(label))
  );
}

describe('seller return journey on the real order detail', () => {
  beforeEach(() => {
    jest.mocked(useIsWideLayout).mockReturnValue(false);
  });

  it('takes a delivered order from request through approval and receipt to one explicit inspected restock', async () => {
    const { server, respond } = createReturnServer();
    const api = await renderJourney(respond);

    await waitFor(() => expect(screen.getByTestId('order-action-requestReturn')).toBeEnabled());
    expect(screen.queryByTestId('order-action-approveReturn')).toBeNull();
    expect(screen.queryByTestId('restock-form')).toBeNull();

    await pressStep('requestReturn');
    await waitFor(() => expect(screen.getByTestId('order-action-approveReturn')).toBeEnabled());
    expect(screen.getByTestId('order-action-rejectReturn')).toBeEnabled();
    expect(screen.queryByTestId('restock-form')).toBeNull();

    await pressStep('approveReturn');
    await waitFor(() => expect(screen.getByTestId('order-action-receiveReturn')).toBeEnabled());
    expect(screen.queryByTestId('restock-form')).toBeNull();

    await pressStep('receiveReturn');
    expect(screen.getByTestId('order-action-success')).toHaveTextContent(
      ORDER_STEP_SUCCESS_MESSAGES.receiveReturn
    );
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());

    // Receiving moved no stock: the three steps wrote only their own endpoint, with no payload, version or key.
    const writesBeforeRestock = postsOf(api.requests);
    expect(writesBeforeRestock.map((request) => request.path)).toEqual([
      RETURN_STEPS.requestReturn.path,
      RETURN_STEPS.approveReturn.path,
      RETURN_STEPS.receiveReturn.path,
    ]);
    for (const write of writesBeforeRestock) {
      expect(write.body).toBeUndefined();
      expect(write.idempotencyKey).toBeNull();
    }
    expect(server.restockedQuantity).toBeNull();

    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '1');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    expect(screen.getByTestId('restock-review')).toBeOnTheScreen();
    expect(postsOf(api.requests)).toHaveLength(3);

    const readsBeforeConfirm = api.requests.length;
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    await waitFor(() => expect(screen.getByTestId('restock-recorded')).toBeOnTheScreen());

    // Confirming re-read the position first, then sent exactly the reviewed line once; nothing else was written.
    const sinceConfirm = api.requests.slice(readsBeforeConfirm);
    const restockIndex = sinceConfirm.findIndex((request) => request.path === RESTOCK_PATH);
    expect(restockIndex).toBeGreaterThan(0);
    expect(sinceConfirm[restockIndex - 1]).toMatchObject({ method: 'GET', path: POSITION_PATH });
    expect(sinceConfirm[restockIndex]).toMatchObject({
      method: 'POST',
      body: { lines: [{ orderItemId: LINE_ID, quantity: 1 }] },
      idempotencyKey: null,
    });
    expect(postsOf(api.requests)).toHaveLength(4);
    expect(api.requests.some((request) => /\/(payments|refunds)$/.test(request.path))).toBe(false);
    expect(api.requests.some((request) => request.path.endsWith('/return/close'))).toBe(false);
    expect(screen.getByTestId('restock-recorded')).toHaveTextContent('Restocked 1 unit.');
    expect(server.restockedQuantity).toBe(1);

    await waitFor(() => expect(screen.queryByTestId('restock-form')).toBeNull());
    expect(
      screen.getByText(
        `Shipped ${SHIPPED_QUANTITY} · ${RETURN_POSITION_STRINGS.restockedOf(1, SHIPPED_QUANTITY)}`
      )
    ).toBeOnTheScreen();
    expect(screen.getByText(RETURN_POSITION_STRINGS.allRestockedNote)).toBeOnTheScreen();
    expect(screen.getByTestId('return-no-refund-note')).toBeOnTheScreen();
  });

  it('takes a shipped parcel that came back to origin through request, approval and receipt to an explicit restock', async () => {
    const { server, respond } = createReturnServer('none', 'shipped');
    const api = await renderJourney(respond);

    await waitFor(() => expect(screen.getByTestId('order-action-returnToOrigin')).toBeEnabled());
    expect(screen.queryByTestId('order-action-requestReturn')).toBeNull();
    await pressStep('returnToOrigin');

    // The parcel is back but nothing was restocked, refunded or requested by that step alone.
    await waitFor(() =>
      expect(screen.getByTestId('return-rto-note')).toHaveTextContent(
        RETURN_POSITION_STRINGS.rtoNote
      )
    );
    expect(screen.getByTestId('return-no-refund-note')).toBeOnTheScreen();
    expect(screen.queryByTestId('restock-form')).toBeNull();
    expect(server.restockedQuantity).toBeNull();

    await waitFor(() => expect(screen.getByTestId('order-action-requestReturn')).toBeEnabled());
    await pressStep('requestReturn');
    await waitFor(() => expect(screen.getByTestId('order-action-approveReturn')).toBeEnabled());
    await pressStep('approveReturn');
    await waitFor(() => expect(screen.getByTestId('order-action-receiveReturn')).toBeEnabled());
    await pressStep('receiveReturn');
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());

    expect(postsOf(api.requests).map((request) => request.path)).toEqual([
      RETURN_TO_ORIGIN_PATH,
      RETURN_STEPS.requestReturn.path,
      RETURN_STEPS.approveReturn.path,
      RETURN_STEPS.receiveReturn.path,
    ]);
    for (const write of postsOf(api.requests)) {
      expect(write.body).toBeUndefined();
      expect(write.idempotencyKey).toBeNull();
    }
    expect(server.restockedQuantity).toBeNull();

    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '2');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    await waitFor(() => expect(screen.getByTestId('restock-recorded')).toBeOnTheScreen());

    const restocks = postsOf(api.requests).filter((request) => request.path === RESTOCK_PATH);
    expect(restocks).toHaveLength(1);
    expect(restocks[0]?.body).toEqual({ lines: [{ orderItemId: LINE_ID, quantity: 2 }] });
    expect(server.restockedQuantity).toBe(2);
    expect(screen.getByTestId('return-rto-note')).toBeOnTheScreen();
    expect(api.requests.some((request) => /\/(payments|refunds)$/.test(request.path))).toBe(false);
  });

  it('ends a rejected return without offering a restock, a receipt or any write beyond the two steps', async () => {
    const { server, respond } = createReturnServer();
    const api = await renderJourney(respond);

    await pressStep('requestReturn');
    await waitFor(() => expect(screen.getByTestId('order-action-rejectReturn')).toBeEnabled());
    await pressStep('rejectReturn');

    await waitFor(() => expect(screen.queryByTestId('order-action-approveReturn')).toBeNull());
    expect(screen.queryByTestId('order-action-receiveReturn')).toBeNull();
    expect(screen.queryByTestId('restock-form')).toBeNull();
    await waitFor(() =>
      expect(screen.getByText(RETURN_POSITION_STRINGS.rejectedNote)).toBeOnTheScreen()
    );
    expect(postsOf(api.requests).map((request) => request.path)).toEqual([
      RETURN_STEPS.requestReturn.path,
      RETURN_STEPS.rejectReturn.path,
    ]);
    expect(server.returnStatus).toBe('rejected');
    expect(server.restockedQuantity).toBeNull();
  });

  it('shows the server refusal of a step the return has already passed, confirms nothing and reads the order again', async () => {
    const { server, respond } = createReturnServer('requested');
    const api = await renderJourney(respond);
    await waitFor(() => expect(screen.getByTestId('order-action-approveReturn')).toBeEnabled());

    // Another session rejects the return after this screen read it as requested.
    server.returnStatus = 'rejected';
    server.version += 1;
    const readsBefore = api.requests.filter((request) => request.method === 'GET').length;
    await fireEvent.press(screen.getByTestId('order-action-approveReturn'));

    await waitFor(() => expect(screen.getByTestId('order-action-error')).toBeOnTheScreen());
    expect(screen.getByTestId('order-action-error')).toHaveTextContent(
      /A return that is rejected cannot move to approved\./
    );
    expect(screen.queryByTestId('order-action-success')).toBeNull();
    expect(postsOf(api.requests)).toHaveLength(1);
    expect(postsOf(api.requests)[0]?.path).toBe(RETURN_STEPS.approveReturn.path);
    await waitFor(() =>
      expect(api.requests.filter((request) => request.method === 'GET').length).toBeGreaterThan(
        readsBefore
      )
    );
    await waitFor(() => expect(screen.queryByTestId('order-action-approveReturn')).toBeNull());
    await expectReturnStatus('Return rejected');
  });

  it('keeps the receipt without restocking when the restock is refused, and shows the refusal', async () => {
    const { server, respond } = createReturnServer('received');
    const api = await renderJourney((request) =>
      request.path === RESTOCK_PATH
        ? errorResponse(409, 'idempotency_conflict', 'Restock differs from the first attempt.')
        : respond(request)
    );
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());

    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '2');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    await waitFor(() => expect(screen.getByTestId('restock-error')).toBeOnTheScreen());
    expect(screen.getByTestId('restock-error')).toHaveTextContent(
      ORDER_DETAIL_STRINGS.restockConflict
    );
    expect(screen.queryByTestId('restock-recorded')).toBeNull();
    expect(
      api.requests.filter((request) => request.method === 'POST' && request.path === RESTOCK_PATH)
    ).toHaveLength(1);
    expect(server.restockedQuantity).toBeNull();
    expect(screen.queryByTestId('order-action-error')).toBeNull();
    await expectReturnStatus('Return received');
  });

  it('never offers a step or a restock to a member without the order permission, and sends nothing', async () => {
    const { respond } = createReturnServer('received');
    const api = createFakeApi(respond);
    await renderWithApi(
      <OrderDetailScreen
        orderId={ORDER_ID}
        returnStockEnabled
        workspace={{ ...WORKSPACE, permissions: ['orders.read'] }}
      />,
      api
    );

    await waitFor(() => expect(screen.getByTestId('order-return')).toBeOnTheScreen());
    // The position has its own asynchronous read; check the actual disabled controls once it settles.
    await screen.findByTestId('restock-submit');
    expect(screen.getByTestId('order-action-closeReturn')).toBeDisabled();
    expect(screen.getByTestId('restock-submit')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('order-action-closeReturn'));
    await fireEvent.press(screen.getByTestId('restock-submit'));
    expect(postsOf(api.requests)).toHaveLength(0);
  });
});
