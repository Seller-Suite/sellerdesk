import type { RecordLedgerEntryInput } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { PaymentCard } from '../../src/components/paymentCard';
import type { RegisteredLedger } from '../../src/components/registeredLedgerEntryForm';
import { buildOrderDetail, buildOrderTarget } from '../utils/orderFixtures';

const target = buildOrderTarget();
const order = buildOrderDetail({
  payment: { paidMinor: 50000, refundedMinor: 0, netPaidMinor: 50000, remainingMinor: 60790 },
});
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
  type Snapshot = ReturnType<RegisteredLedger['getSnapshot']>;
  let state: Snapshot = { status: 'checking' };
  let live = true;
  let enabled = true;
  const listeners = new Set<() => void>();
  function update(status: Snapshot['status']) {
    state = { status };
    listeners.forEach((notify) => notify());
  }
  const ledger: RegisteredLedger = {
    orderId: target.orderId,
    userId: target.userId,
    workspaceId: target.workspaceId,
    isCurrent: () => live,
    canSubmit: () => enabled,
    getSnapshot: () => state,
    subscribe: (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    inspect: jest.fn(),
    resolve: jest.fn(),
    submit: jest.fn((_state: Snapshot, _order: string, _input: RecordLedgerEntryInput) =>
      update('busy')
    ),
  };
  return {
    ledger,
    update,
    retire: () => {
      live = false;
    },
    disable: () => {
      enabled = false;
    },
  };
}
function card(
  f: ReturnType<typeof fixture>,
  overrides: Partial<Parameters<typeof PaymentCard>[0]> = {}
) {
  return (
    <PaymentCard
      order={order}
      target={target}
      permissions={target.permissions}
      registeredLedger={f.ledger}
      {...overrides}
    />
  );
}
beforeEach(() => mockButtons.clear());

it('uses the existing amount parser, limit, method and reference and no legacy mutation when injected', async () => {
  const f = fixture();
  await render(card(f));
  expect(f.ledger.inspect).toHaveBeenCalled();
  expect(screen.getByText('Checking payment recovery…')).toBeOnTheScreen();
  await act(async () => f.update('ready'));
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), 'bad');
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  expect(f.ledger.submit).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '5000');
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  expect(f.ledger.submit).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '125.50');
  await fireEvent.press(screen.getAllByRole('radio', { name: 'Cash' })[0]!);
  await fireEvent.changeText(screen.getByTestId('ledger-payment-reference'), ' TEST-REF ');
  const original = mockButtons.get('Record payment')!;
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  expect(f.ledger.submit).toHaveBeenCalledWith(expect.any(Object), target.orderId, {
    kind: 'payment',
    method: 'cash',
    amountMinor: 12550,
    reference: 'TEST-REF',
  });
  await act(async () => original());
  expect(f.ledger.submit).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('ledger-refund-submit')).toBeDisabled();
});

it('only explicit current blocked status and fence actions are admitted', async () => {
  const f = fixture();
  await render(card(f));
  await act(async () => f.update('blocked'));
  const old = mockButtons.get('Check status')!;
  await fireEvent.press(screen.getByText('Check status'));
  await fireEvent.press(screen.getByText('Cancel unresolved attempt if not recorded'));
  expect(f.ledger.resolve).toHaveBeenNthCalledWith(1, f.ledger.getSnapshot(), false);
  expect(f.ledger.resolve).toHaveBeenNthCalledWith(2, f.ledger.getSnapshot(), true);
  await act(async () => f.update('committed'));
  expect(screen.getByText(/server confirmed an earlier payment or refund/)).toBeOnTheScreen();
  await act(async () => old());
  expect(f.ledger.resolve).toHaveBeenCalledTimes(2);
  await act(async () => f.update('discarded'));
  expect(
    screen.getByText(/server confirmed the earlier attempt was not recorded/)
  ).toBeOnTheScreen();
  await act(async () => f.update('retired'));
  expect(screen.queryByTestId('ledger-payment-reference')).toBeNull();
  expect(screen.getByText('Payment recovery is unavailable in this opening.')).toBeOnTheScreen();
});

it('no role or availability means no form; missing or mismatched staging never falls back', async () => {
  const f = fixture();
  const r = await render(card(f, { permissions: ['orders.read'] }));
  expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
  expect(screen.getByTestId('ledger-payment-unavailable')).toBeOnTheScreen();
  await r.rerender(card(f, { order: buildOrderDetail({ status: 'cancelled' }) }));
  expect(screen.getByTestId('ledger-payment-unavailable')).toBeOnTheScreen();
  await r.rerender(card(f, { registeredLedger: null }));
  expect(screen.queryByTestId('ledger-refund-submit')).toBeNull();
  await r.rerender(card(f, { target: { ...target, workspaceId: 'different' } }));
  expect(screen.getByText('Payment recovery is unavailable in this opening.')).toBeOnTheScreen();
});

it('retained actions cannot cross replacement and current staged-dispatch retirement', async () => {
  const f = fixture();
  const r = await render(card(f));
  await act(async () => f.update('ready'));
  await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '100');
  const retained = mockButtons.get('Record refund')!;
  f.disable();
  await act(async () => retained());
  expect(f.ledger.submit).not.toHaveBeenCalled();
  f.retire();
  const next = fixture();
  await r.rerender(card(next));
  await act(async () => next.update('ready'));
  await waitFor(() => expect(screen.getByTestId('ledger-refund-amount').props.value).toBe(''));
  await act(async () => retained());
  expect(next.ledger.submit).not.toHaveBeenCalled();
});
