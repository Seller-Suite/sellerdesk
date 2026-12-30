import { render, screen } from '@testing-library/react-native';

import { CustomerCard } from '../../src/components/customerCard';
import { buildOrderDetail } from '../utils/orderFixtures';

describe('CustomerCard', () => {
  it('shows the recipient and the address of a delivery order', async () => {
    await render(<CustomerCard order={buildOrderDetail()} />);

    expect(screen.getByText('TEST-ONLY Recipient')).toBeOnTheScreen();
    expect(screen.getByTestId('order-address')).toBeOnTheScreen();
    expect(screen.getByText('1 Example Road')).toBeOnTheScreen();
  });

  it('shows the customer without an address section for a pickup or counter order', async () => {
    await render(
      <CustomerCard
        order={buildOrderDetail({ fulfilmentMethod: 'pickup', shippingAddress: null })}
      />
    );

    expect(screen.getByTestId('order-customer')).toBeOnTheScreen();
    expect(screen.queryByTestId('order-address')).not.toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY Recipient')).not.toBeOnTheScreen();
  });
});
