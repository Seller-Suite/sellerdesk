import { useIsWideLayout } from '@repo/ui';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { ORDER_DETAIL_STRINGS } from '../../src/constants';
import { OrderDetailScreen } from '../../src/screens/orderDetailScreen';
import type { OrderWorkspaceScope } from '../../src/types';
import { createFakeApi, errorResponse, renderWithApi } from '../utils/fakeApi';
import { FULL_ORDER_PERMISSIONS, ORDER_ID, USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return { ...actual, useIsWideLayout: jest.fn(() => false) };
});

const WORKSPACE: OrderWorkspaceScope = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: FULL_ORDER_PERMISSIONS,
};

describe('order detail loading and refusal states', () => {
  beforeEach(() => {
    jest.mocked(useIsWideLayout).mockReturnValue(false);
  });

  it('announces the loading placeholder as a progress bar named for the order and offers a way back', async () => {
    const api = createFakeApi(() => new Promise<Response>(() => undefined));
    const onBack = jest.fn();

    await renderWithApi(
      <OrderDetailScreen onBack={onBack} orderId={ORDER_ID} workspace={WORKSPACE} />,
      api
    );

    const loading = screen.getByRole('progressbar', { name: ORDER_DETAIL_STRINGS.loading });
    expect(loading).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('order-detail-loading-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('shows no back control while loading when the screen has nowhere to go back to', async () => {
    const api = createFakeApi(() => new Promise<Response>(() => undefined));

    await renderWithApi(<OrderDetailScreen orderId={ORDER_ID} workspace={WORKSPACE} />, api);

    expect(screen.getByTestId('order-detail-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('order-detail-loading-back')).toBeNull();
  });

  it('offers a way back, and no retry, when the server refuses the order with 403', async () => {
    const api = createFakeApi(() => errorResponse(403, 'forbidden', 'No.'));
    const onBack = jest.fn();

    await renderWithApi(
      <OrderDetailScreen onBack={onBack} orderId={ORDER_ID} workspace={WORKSPACE} />,
      api
    );

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.forbiddenTitle)).toBeOnTheScreen()
    );
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.retryLabel)).toBeNull();
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.backLabel));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
