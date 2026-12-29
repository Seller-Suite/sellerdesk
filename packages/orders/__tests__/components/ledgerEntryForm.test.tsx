import { PAYMENT_METHODS } from '@repo/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { LedgerEntryForm, type LedgerEntryFormProps } from '../../src/components/ledgerEntryForm';
import { LEDGER_FORM_STRINGS, ORDER_DETAIL_STRINGS } from '../../src/constants';
import {
  createFakeApi,
  errorResponse,
  jsonResponse,
  renderWithApi,
  type FakeApi,
} from '../utils/fakeApi';
import { LEDGER_RESULT, ORDER_ID, WORKSPACE_ID, buildOrderTarget } from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const REMAINING_MINOR = 60790;

/** Renders the payment form with the given availability; every other prop is the usual open payment. */
async function renderPaymentForm(api: FakeApi, overrides: Partial<LedgerEntryFormProps> = {}) {
  return renderWithApi(
    <LedgerEntryForm
      available
      kind="payment"
      limitMinor={REMAINING_MINOR}
      permitted
      target={TARGET}
      unavailableReason="Nothing is left to collect on this order."
      {...overrides}
    />,
    api
  );
}

describe('LedgerEntryForm', () => {
  it('explains why no entry can be recorded instead of showing the inputs', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderPaymentForm(api, { available: false });

    expect(screen.getByTestId('ledger-payment-unavailable')).toBeOnTheScreen();
    expect(screen.getByText('Nothing is left to collect on this order.')).toBeOnTheScreen();
    expect(screen.queryByTestId('ledger-payment-amount')).toBeNull();
  });

  it('explains the role limit instead of showing the inputs when the member may not record it', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderPaymentForm(api, { permitted: false });

    expect(screen.getByText(ORDER_DETAIL_STRINGS.ledgerRoleNote)).toBeOnTheScreen();
    expect(screen.queryByTestId('ledger-payment-amount')).toBeNull();
  });

  it('refuses text that is not an amount before anything is sent', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));

    await renderPaymentForm(api);
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), 'abc');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    expect(
      screen.getByText('Enter an amount in rupees, such as 1250 or 1250.50.')
    ).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('refuses an amount above what is still due before anything is sent', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));

    await renderPaymentForm(api);
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '700');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    expect(
      screen.getByText('This is more than the ₹607.90 still due on the order.')
    ).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('sends the entry with a key, then confirms it only after the server records it', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));

    await renderPaymentForm(api);
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '500');
    await fireEvent.changeText(screen.getByTestId('ledger-payment-reference'), 'TEST-ONLY-REF-1');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() => expect(screen.getByTestId('ledger-payment-recorded')).toBeOnTheScreen());
    expect(
      screen.getByText(`${LEDGER_FORM_STRINGS.payment.title}: ₹500.00 recorded.`)
    ).toBeOnTheScreen();
    expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/payments` });
    expect(api.requests[0]?.idempotencyKey).toEqual(expect.any(String));
    expect(api.requests[0]?.body).toEqual({
      amountMinor: 50000,
      method: 'upi',
      reference: 'TEST-ONLY-REF-1',
    });
  });

  it('sends a chosen method', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));
    const chosen = PAYMENT_METHODS.find((method) => method !== 'upi');

    await renderPaymentForm(api);
    await fireEvent.press(screen.getByTestId(`payment-method-${chosen}`));
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '10');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() => expect(api.requests).toHaveLength(1));
    expect(api.requests[0]?.body).toMatchObject({ method: chosen });
  });

  it('reuses the same key when the seller retries after a dropped connection', async () => {
    let attempt = 0;
    const api = createFakeApi(() => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError('Network request failed');
      }
      return jsonResponse(LEDGER_RESULT, 201);
    });

    await renderPaymentForm(api);
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '500');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() =>
      expect(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel)).toBeOnTheScreen()
    );
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));

    await waitFor(() => expect(screen.getByTestId('ledger-payment-recorded')).toBeOnTheScreen());
    expect(api.requests).toHaveLength(2);
    expect(api.requests[1]?.idempotencyKey).toBe(api.requests[0]?.idempotencyKey);
  });

  it('shows a server amount message beside the amount, once', async () => {
    const api = createFakeApi(() =>
      errorResponse(422, 'validation_failed', 'Check the form.', {
        amountMinor: 'Amount is too high.',
      })
    );

    await renderPaymentForm(api);
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '500');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() => expect(screen.getByText('Amount is too high.')).toBeOnTheScreen());
    expect(screen.getAllByText('Amount is too high.')).toHaveLength(1);
    expect(screen.queryByTestId('ledger-payment-error')).toBeOnTheScreen();
  });

  it('renders the refund variant with its own copy and limit', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderPaymentForm(api, { kind: 'refund', limitMinor: 50000 });

    expect(screen.getByTestId('ledger-refund-form')).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-submit')).toBeOnTheScreen();
    expect(screen.getByText('Up to ₹500.00')).toBeOnTheScreen();
  });
});
