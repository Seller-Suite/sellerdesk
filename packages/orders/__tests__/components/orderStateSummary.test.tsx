import { render, screen } from '@testing-library/react-native';
import type { FulfilmentMethod } from '@repo/contracts';

import { OrderStateSummary } from '../../src/components/orderStateSummary';
import {
  FULFILMENT_METHOD_LABELS,
  FULFILMENT_STATUS_LABELS,
  IN_PERSON_FULFILMENT_STATUS_LABELS,
  ORDER_DETAIL_STRINGS,
  RETURN_STATUS_LABELS,
  UNRECORDED_STATE_LABEL,
} from '../../src/constants';
import { buildOrderDetail } from '../utils/orderFixtures';

describe('OrderStateSummary', () => {
  it.each([
    ['courier', 'Courier'],
    ['local_delivery', 'Local delivery'],
    ['pickup', 'Customer pickup'],
    ['counter', 'Counter sale'],
  ] as const)('shows the %s delivery method as %s', async (method, label) => {
    await render(<OrderStateSummary order={buildOrderDetail({ fulfilmentMethod: method })} />);

    expect(FULFILMENT_METHOD_LABELS[method]).toBe(label);
    expect(screen.getByTestId('fulfilment-method')).toHaveTextContent(`Delivery method${label}`);
  });

  it.each(['courier', 'local_delivery'] as const satisfies readonly FulfilmentMethod[])(
    'says tracking is not available yet for a %s order',
    async (method) => {
      await render(<OrderStateSummary order={buildOrderDetail({ fulfilmentMethod: method })} />);

      expect(screen.getByText(ORDER_DETAIL_STRINGS.trackingNote)).toBeOnTheScreen();
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).not.toBeOnTheScreen();
    }
  );

  it.each(['pickup', 'counter'] as const satisfies readonly FulfilmentMethod[])(
    'does not say a %s order was handed over while it is pending, and shows no tracking',
    async (method) => {
      await render(
        <OrderStateSummary
          order={buildOrderDetail({
            fulfilmentMethod: method,
            fulfilmentStatus: 'unfulfilled',
            shippingAddress: null,
          })}
        />
      );

      expect(screen.getByTestId('fulfilment-status')).toHaveTextContent(
        `Fulfilment${IN_PERSON_FULFILMENT_STATUS_LABELS.unfulfilled}`
      );
      expect(screen.getByText(ORDER_DETAIL_STRINGS.pendingHandoverNote)).toBeOnTheScreen();
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).not.toBeOnTheScreen();
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.trackingNote)).not.toBeOnTheScreen();
      expect(screen.queryByText(/handed over\b/i)).not.toBeOnTheScreen();
    }
  );

  it('reads a packed pickup order as ready for handover, not as handed over', async () => {
    await render(
      <OrderStateSummary
        order={buildOrderDetail({
          fulfilmentMethod: 'pickup',
          fulfilmentStatus: 'packed',
          shippingAddress: null,
        })}
      />
    );

    expect(screen.getByTestId('fulfilment-status')).toHaveTextContent(
      'FulfilmentReady for handover'
    );
    expect(screen.getByText(ORDER_DETAIL_STRINGS.pendingHandoverNote)).toBeOnTheScreen();
  });

  it.each(['pickup', 'counter'] as const satisfies readonly FulfilmentMethod[])(
    'says a %s order was handed over only once the server records it delivered',
    async (method) => {
      await render(
        <OrderStateSummary
          order={buildOrderDetail({
            fulfilmentMethod: method,
            fulfilmentStatus: 'delivered',
            shippingAddress: null,
          })}
        />
      );

      expect(screen.getByTestId('fulfilment-status')).toHaveTextContent('FulfilmentHanded over');
      expect(screen.getByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).toBeOnTheScreen();
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.pendingHandoverNote)).not.toBeOnTheScreen();
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.trackingNote)).not.toBeOnTheScreen();
    }
  );

  it('keeps a shipped or returned-to-origin in-person status as recorded instead of inventing one', async () => {
    await render(
      <OrderStateSummary
        order={buildOrderDetail({
          fulfilmentMethod: 'counter',
          fulfilmentStatus: 'rto',
          shippingAddress: null,
        })}
      />
    );

    expect(screen.getByTestId('fulfilment-status')).toHaveTextContent(
      `Fulfilment${FULFILMENT_STATUS_LABELS.rto}`
    );
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).not.toBeOnTheScreen();
  });

  it('keeps the courier fulfilment labels unchanged', async () => {
    await render(
      <OrderStateSummary order={buildOrderDetail({ fulfilmentStatus: 'unfulfilled' })} />
    );

    expect(screen.getByTestId('fulfilment-status')).toHaveTextContent(
      `Fulfilment${FULFILMENT_STATUS_LABELS.unfulfilled}`
    );
  });

  it('fails safe on an unknown or missing method: no label guess and no tracking or handover claim', async () => {
    const unknownMethod = 'drone' as unknown as FulfilmentMethod;
    const { rerender } = await render(
      <OrderStateSummary order={buildOrderDetail({ fulfilmentMethod: unknownMethod })} />
    );

    expect(screen.getByTestId('fulfilment-method')).toHaveTextContent(
      `Delivery method${UNRECORDED_STATE_LABEL}`
    );
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.trackingNote)).not.toBeOnTheScreen();
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.pendingHandoverNote)).not.toBeOnTheScreen();
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).not.toBeOnTheScreen();

    const missingMethod = undefined as unknown as FulfilmentMethod;
    await rerender(
      <OrderStateSummary order={buildOrderDetail({ fulfilmentMethod: missingMethod })} />
    );

    expect(screen.getByTestId('fulfilment-method')).toHaveTextContent(
      `Delivery method${UNRECORDED_STATE_LABEL}`
    );
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.trackingNote)).not.toBeOnTheScreen();
  });

  it.each(['legacy_state', 'constructor', '__proto__'])(
    'shows %s fulfilment, order and return values as not recorded',
    async (unknownValue) => {
      await render(
        <OrderStateSummary
          order={buildOrderDetail({
            status: unknownValue as unknown as 'new',
            fulfilmentStatus: unknownValue as unknown as 'packed',
            returnStatus: unknownValue as unknown as 'none',
            fulfilmentMethod: 'pickup',
            shippingAddress: null,
          })}
        />
      );

      expect(screen.getByTestId('fulfilment-status')).toHaveTextContent(
        `Fulfilment${UNRECORDED_STATE_LABEL}`
      );
      expect(screen.getAllByText(UNRECORDED_STATE_LABEL)).toHaveLength(3);
      expect(screen.queryByText(ORDER_DETAIL_STRINGS.handedOverInPersonNote)).not.toBeOnTheScreen();
    }
  );

  it('keeps the order, fulfilment and return states as the server recorded them', async () => {
    await render(
      <OrderStateSummary
        order={buildOrderDetail({ fulfilmentStatus: 'rto', returnStatus: 'received' })}
      />
    );

    expect(screen.getByText(FULFILMENT_STATUS_LABELS.rto)).toBeOnTheScreen();
    expect(screen.getByText(RETURN_STATUS_LABELS.received)).toBeOnTheScreen();
  });
});
