import type { OrderListItem } from '@repo/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import {
  OrderDirectoryHeader,
  OrderDirectoryRow,
  useOrderDirectoryWide,
} from '@/orders/orderDirectory/orderDirectoryPresentation';

import { buildScope, buildWindow } from '../../utils/quickEditFixtures';

const row: OrderListItem = {
  id: '11111111-1111-4111-8111-111111111111',
  customerId: '22222222-2222-4222-8222-222222222222',
  conversationId: '33333333-3333-4333-8333-333333333333',
  orderNumber: 'ORD-000123',
  status: 'shipped',
  fulfilmentStatus: 'shipped',
  returnStatus: 'requested',
  paymentStatus: 'partially_paid',
  currency: 'INR',
  lineCount: 2,
  unitCount: 3,
  totalMinor: 184700,
  payment: { paidMinor: 80000, refundedMinor: 0, netPaidMinor: 80000, remainingMinor: 104700 },
  createdAt: '2026-12-30T10:00:00.000Z',
  updatedAt: '2026-12-30T11:00:00.000Z',
};

const scope = buildScope();
const originalDimensions = {
  window: Dimensions.get('window'),
  screen: Dimensions.get('screen'),
};
const mockOpen = new Map<string, () => void>();

// Capture the actual React Native callback so a retired row action can be invoked directly.
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Pressable: (props: React.ComponentProps<typeof actual.Pressable>) => {
      if (props.accessibilityLabel?.startsWith('Open order ') && props.onPress) {
        mockOpen.set(props.accessibilityLabel, () => props.onPress?.({} as never));
      }
      return <actual.Pressable {...props} />;
    },
  };
});

function DirectoryPresentation(
  props: Omit<React.ComponentProps<typeof OrderDirectoryRow>, 'wide'>
) {
  const wide = useOrderDirectoryWide();
  return (
    <>
      {wide ? <OrderDirectoryHeader /> : null}
      <OrderDirectoryRow {...props} wide={wide} />
    </>
  );
}

afterEach(async () => {
  await act(async () => cleanup());
  mockOpen.clear();
  Dimensions.set(originalDimensions);
});

it.each([
  [1280, true],
  [1440, true],
  [1024, false],
  [800, false],
  [390, false],
  [320, false],
])('uses a table only for a wide workspace (%i px)', async (width, wide) => {
  Dimensions.set(buildWindow(width));
  await render(<DirectoryPresentation order={row} scope={scope} onOpen={jest.fn()} />);
  expect(screen.queryByTestId('orderDirectoryTableHeader') !== null).toBe(wide);
  expect(screen.queryByTestId(`orderDirectoryTableRow-${row.id}`) !== null).toBe(wide);
  expect(screen.queryByTestId(`orderDirectoryCard-${row.id}`) !== null).toBe(!wide);
  expect(screen.getByRole('button', { name: 'Open order ORD-000123' })).toBeOnTheScreen();
  expect(screen.getByText('₹1,847.00')).toBeOnTheScreen();
  expect(screen.getByText('Remaining ₹1,047.00')).toBeOnTheScreen();
  expect(screen.getByLabelText('Payment: Partially paid')).toBeOnTheScreen();
  expect(screen.getByText('Return: Requested')).toBeOnTheScreen();
  expect(
    screen.getByRole('button', { name: 'Order status ORD-000123, currently Shipped' })
  ).toBeOnTheScreen();
  expect(screen.queryByText(row.customerId)).toBeNull();
  expect(screen.queryByText('33333333-3333-4333-8333-333333333333')).toBeNull();
  expect(screen.queryByText('Customer')).toBeNull();
  expect(screen.queryByText('Channel')).toBeNull();
  expect(screen.queryByText('Pickup')).toBeNull();
  expect(screen.queryByText('Walk-in')).toBeNull();
});

it('uses the actual creation timestamp on the wide layout and a truthful stock-free order table', async () => {
  await render(<OrderDirectoryHeader />);
  expect(screen.getByText('Order')).toBeOnTheScreen();
  expect(screen.getByText('Fulfillment status')).toBeOnTheScreen();
  expect(screen.getByText('Status')).toBeOnTheScreen();
  expect(screen.getByText('Payment')).toBeOnTheScreen();
  expect(screen.getByText('Total')).toBeOnTheScreen();
  await cleanup();
  await render(<OrderDirectoryRow order={row} scope={scope} wide onOpen={jest.fn()} />);
  expect(
    screen.getByText(
      new Intl.DateTimeFormat('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(row.createdAt))
    )
  ).toBeOnTheScreen();
  expect(screen.getByText('3 units')).toBeOnTheScreen();
});

it.each(['paid', 'unpaid', 'partially_paid', 'refunded'] as const)(
  'presents the literal %s payment status, not an editable control',
  async (paymentStatus) => {
    const label = paymentStatus.replace('_', ' ');
    const expectation = `Payment: ${label[0].toUpperCase()}${label.slice(1)}`;
    await render(
      <OrderDirectoryRow
        order={{ ...row, paymentStatus, returnStatus: 'none' }}
        scope={scope}
        wide={false}
        onOpen={jest.fn()}
      />
    );
    expect(screen.getByLabelText(expectation)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: expectation })).toBeNull();
    expect(screen.queryByText('Return: None')).toBeNull();
  }
);

it.each([false, true])(
  'opens the existing detail only from sibling actions (wide=%s)',
  async (wide) => {
    Dimensions.set(buildWindow(wide ? 1280 : 390));
    const onOpen = jest.fn();
    await render(<OrderDirectoryRow order={row} scope={scope} wide={wide} onOpen={onOpen} />);
    const open = screen.getByRole('button', { name: 'Open order ORD-000123' });
    expect(within(open).queryAllByRole('button')).toEqual([]);
    await fireEvent.press(open);
    expect(onOpen).toHaveBeenNthCalledWith(1, row.id);
    await fireEvent.press(
      screen.getByRole('button', { name: 'Order status ORD-000123, currently Shipped' })
    );
    expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
      'Open order details',
    ]);
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Open order details' }));
    expect(onOpen).toHaveBeenNthCalledWith(2, row.id);
  }
);

it('retires a retained row callback on replacement, permission loss and teardown', async () => {
  const onOpen = jest.fn();
  const view = await render(
    <OrderDirectoryRow order={row} scope={scope} wide={false} onOpen={onOpen} />
  );
  const first = mockOpen.get('Open order ORD-000123');
  expect(first).toBeDefined();
  await view.rerender(
    <OrderDirectoryRow
      order={{ ...row, updatedAt: '2026-12-30T12:00:00.000Z' }}
      scope={scope}
      wide={false}
      onOpen={onOpen}
    />
  );
  await act(async () => first?.());
  expect(onOpen).not.toHaveBeenCalled();
  const current = mockOpen.get('Open order ORD-000123');
  await act(async () => current?.());
  expect(onOpen).toHaveBeenCalledWith(row.id);
  await view.rerender(
    <OrderDirectoryRow
      order={row}
      scope={buildScope({ permissions: [] })}
      wide={false}
      onOpen={onOpen}
    />
  );
  expect(screen.queryByRole('button', { name: 'Open order ORD-000123' })).toBeNull();
  expect(screen.queryByText(row.orderNumber)).toBeNull();
  await act(async () => current?.());
  await view.unmount();
  await act(async () => current?.());
  expect(onOpen).toHaveBeenCalledTimes(1);
});
