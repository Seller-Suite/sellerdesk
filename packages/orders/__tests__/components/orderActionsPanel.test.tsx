import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { OrderActionsPanel } from '../../src/components/orderActionsPanel';
import {
  CANCEL_DIALOG_STRINGS,
  ORDER_DETAIL_STRINGS,
  ORDER_STEP_SUCCESS_MESSAGES,
} from '../../src/constants';
import { createFakeApi, errorResponse, jsonResponse, renderWithApi } from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildPublicOrder,
  ORDER_ID,
  WORKSPACE_ID,
  buildOrderTarget,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const MEMBER_WITH_ORDERS = ['orders.read', 'orders.create'] as const;
const MEMBER_READ_ONLY = ['orders.read'] as const;

describe('OrderActionsPanel', () => {
  it('shows the steps the state allows, grouped under their headings', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );

    expect(screen.getByTestId('order-action-cancel')).toBeOnTheScreen();
    expect(screen.getByTestId('order-action-pack')).toBeOnTheScreen();
    expect(screen.getByText('Order')).toBeOnTheScreen();
    expect(screen.getByText('Fulfilment')).toBeOnTheScreen();
    expect(screen.queryByTestId('order-action-ship')).toBeNull();
  });

  it('disables each step and explains why when the member lacks the permission', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_READ_ONLY}
        target={TARGET}
      />,
      api
    );

    expect(screen.getByTestId('order-action-pack')).toBeDisabled();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.stepRoleNote)).toBeOnTheScreen();
  });

  it('sends the step with the version on screen and confirms it only after the server answers', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ order: buildPublicOrder({ fulfilmentStatus: 'packed' }) })
    );

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-pack'));

    await waitFor(() => expect(screen.getByTestId('order-action-success')).toBeOnTheScreen());
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/pack` });
    expect(api.requests[0]?.body).toEqual({ expectedVersion: 3 });
    expect(screen.getByText(ORDER_STEP_SUCCESS_MESSAGES.pack)).toBeOnTheScreen();
  });

  it('asks before cancelling and sends nothing when the seller keeps the order', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ order: buildPublicOrder({ status: 'cancelled' }) })
    );

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-cancel'));

    expect(screen.getByTestId('cancel-order-dialog')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);

    await fireEvent.press(screen.getByText(CANCEL_DIALOG_STRINGS.keep));
    expect(api.requests).toHaveLength(0);
  });

  it('sends the cancel once the seller confirms it in the dialog', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ order: buildPublicOrder({ status: 'cancelled' }) })
    );

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-cancel'));
    await fireEvent.press(screen.getByTestId('confirm-cancel-order'));

    await waitFor(() => expect(api.requests).toHaveLength(1));
    expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/cancel` });
  });

  it('offers a reload after a version conflict and calls it when pressed', async () => {
    const api = createFakeApi(() => errorResponse(409, 'order_version_conflict'));
    const onReload = jest.fn();

    await renderWithApi(
      <OrderActionsPanel
        onReload={onReload}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-pack'));

    await waitFor(() => expect(screen.getByTestId('order-action-error')).toBeOnTheScreen());
    expect(screen.getByText(ORDER_DETAIL_STRINGS.versionConflictBody)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.reloadLabel));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('warns that a dropped connection may have saved the change and offers a reload', async () => {
    const api = createFakeApi(() => {
      throw new TypeError('Network request failed');
    });

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-pack'));

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.networkBody)).toBeOnTheScreen()
    );
    expect(screen.getByText(ORDER_DETAIL_STRINGS.unconfirmedChangeNote)).toBeOnTheScreen();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.reloadLabel)).toBeOnTheScreen();
  });

  it('shows the write gate notice without a reload, because nothing changed', async () => {
    const api = createFakeApi(() => errorResponse(503, 'write_gate_off', 'Off.'));

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail()}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );
    await fireEvent.press(screen.getByTestId('order-action-pack'));

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.gateNotice)).toBeOnTheScreen()
    );
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.reloadLabel)).toBeNull();
  });

  it('says so when no step is open, and explains a closed order', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderWithApi(
      <OrderActionsPanel
        onReload={jest.fn()}
        order={buildOrderDetail({ status: 'cancelled' })}
        permissions={MEMBER_WITH_ORDERS}
        target={TARGET}
      />,
      api
    );

    expect(screen.getByTestId('order-no-actions')).toBeOnTheScreen();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.terminalNote)).toBeOnTheScreen();
  });
});
