import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { RestockReturnForm } from '../../src/components/restockReturnForm';
import { ORDER_DETAIL_STRINGS, RESTOCK_FORM_STRINGS } from '../../src/constants';
import { createFakeApi, errorResponse, jsonResponse, renderWithApi } from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildOrderItem,
  buildRestockResult,
  LINE_ID,
  ORDER_ID,
  SECOND_LINE_ID,
  WORKSPACE_ID,
  buildOrderTarget,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const RETURNED_ORDER = buildOrderDetail({
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  items: [
    buildOrderItem({ lineId: LINE_ID, quantity: 2 }),
    buildOrderItem({ lineId: SECOND_LINE_ID, productName: 'TEST-ONLY Shirt', quantity: 1 }),
  ],
});

describe('RestockReturnForm', () => {
  it('shows a quantity field per line and disables the submit for a member who may not restock', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted={false} target={TARGET} />,
      api
    );

    expect(screen.getByTestId(`restock-quantity-${LINE_ID}`)).toBeOnTheScreen();
    expect(screen.getByTestId(`restock-quantity-${SECOND_LINE_ID}`)).toBeOnTheScreen();
    expect(screen.getByTestId('restock-submit')).toBeDisabled();
  });

  it('asks for at least one quantity before sending', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult()));

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.press(screen.getByTestId('restock-submit'));

    expect(screen.getByText('Enter a quantity for at least one line.')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('refuses a quantity above the ordered amount on that line and names the limit', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult()));

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '3');
    await fireEvent.press(screen.getByTestId('restock-submit'));

    expect(screen.getByText('Enter a whole number from 1 to 2.')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('refuses a quantity that is not a whole number', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult()));

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${SECOND_LINE_ID}`), '0.5');
    await fireEvent.press(screen.getByTestId('restock-submit'));

    expect(screen.getByText('Enter a whole number from 1 to 1.')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('sends only the lines with a quantity and confirms the units the server restocked', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '1');
    await fireEvent.press(screen.getByTestId('restock-submit'));

    await waitFor(() => expect(screen.getByTestId('restock-recorded')).toBeOnTheScreen());
    expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/return/restock` });
    expect(api.requests[0]?.body).toEqual({ lines: [{ orderItemId: LINE_ID, quantity: 1 }] });
    expect(screen.getByText('Restocked 1 unit.')).toBeOnTheScreen();
  });

  it('explains a repeated restock with its own copy', async () => {
    const api = createFakeApi(() =>
      errorResponse(409, 'idempotency_conflict', 'Already restocked.')
    );

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '1');
    await fireEvent.press(screen.getByTestId('restock-submit'));

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.restockConflict)).toBeOnTheScreen()
    );
  });

  it('does not offer a retry after a dropped connection, because the restock may already be saved', async () => {
    const api = createFakeApi(() => {
      throw new TypeError('Network request failed');
    });

    await renderWithApi(
      <RestockReturnForm order={RETURNED_ORDER} permitted target={TARGET} />,
      api
    );
    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '1');
    await fireEvent.press(screen.getByTestId('restock-submit'));

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.networkBody)).toBeOnTheScreen()
    );
    expect(screen.getByText(ORDER_DETAIL_STRINGS.unconfirmedChangeNote)).toBeOnTheScreen();
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.retryLabel)).toBeNull();
    expect(screen.getByText(RESTOCK_FORM_STRINGS.title)).toBeOnTheScreen();
  });
});
