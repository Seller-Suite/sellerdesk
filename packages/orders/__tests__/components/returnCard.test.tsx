import { screen, waitFor } from '@testing-library/react-native';

import { ReturnCard } from '../../src/components/returnCard';
import { ORDER_DETAIL_STRINGS, RETURN_POSITION_STRINGS } from '../../src/constants';
import { createFakeApi, jsonResponse, renderWithApi } from '../utils/fakeApi';
import { buildOrderDetail, buildOrderTarget, buildReturnPosition } from '../utils/orderFixtures';

const TARGET = buildOrderTarget();

describe('ReturnCard', () => {
  it('reads no stock record and says nothing is restockable while there is no return', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));

    await renderWithApi(
      <ReturnCard order={buildOrderDetail()} permissions={TARGET.permissions} target={TARGET} />,
      api
    );

    expect(screen.getByTestId('return-status')).toHaveTextContent(/No return/);
    expect(screen.getByText(ORDER_DETAIL_STRINGS.noRestockNote)).toBeOnTheScreen();
    expect(screen.queryByTestId('return-stock-record')).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  it('explains a returned-to-origin parcel without claiming it was restocked or refunded', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition()));

    await renderWithApi(
      <ReturnCard
        order={buildOrderDetail({ status: 'shipped', fulfilmentStatus: 'rto' })}
        permissions={TARGET.permissions}
        target={TARGET}
      />,
      api
    );

    expect(screen.getByTestId('return-rto-note')).toHaveTextContent(
      RETURN_POSITION_STRINGS.rtoNote
    );
    expect(screen.getByTestId('return-no-refund-note')).toHaveTextContent(
      RETURN_POSITION_STRINGS.noRefundNote
    );
    expect(api.requests).toHaveLength(0);
  });

  it('shows the stock record once a return exists', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition({ orderVersion: 3 })));

    await renderWithApi(
      <ReturnCard
        order={buildOrderDetail({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          returnStatus: 'received',
        })}
        permissions={TARGET.permissions}
        stockRecordEnabled
        target={TARGET}
      />,
      api
    );

    await waitFor(() => expect(screen.getByTestId('return-stock-record')).toBeOnTheScreen());
    expect(screen.getByTestId('return-status')).toHaveTextContent(/Return received/);
  });

  it('reads no stock record and offers no restock unless a host turned the stock record on', async () => {
    const api = createFakeApi(() => jsonResponse(buildReturnPosition({ orderVersion: 3 })));

    await renderWithApi(
      <ReturnCard
        order={buildOrderDetail({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          returnStatus: 'received',
        })}
        permissions={TARGET.permissions}
        target={TARGET}
      />,
      api
    );

    expect(screen.getByTestId('return-stock-not-available')).toHaveTextContent(
      RETURN_POSITION_STRINGS.notAvailableHere
    );
    expect(screen.getByTestId('return-status')).toHaveTextContent(/Return received/);
    expect(screen.queryByTestId('return-stock-record')).toBeNull();
    expect(screen.queryByTestId('restock-form')).toBeNull();
    expect(api.requests).toHaveLength(0);
  });
});
