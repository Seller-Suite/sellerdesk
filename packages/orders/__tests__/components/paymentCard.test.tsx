import {
  assertLedgerEntryAllowed,
  derivePaymentStatus,
  remainingMinor,
  summarizeLedger,
} from '@repo/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { PaymentCard } from '../../src/components/paymentCard';
import {
  LEDGER_FORM_STRINGS,
  ORDER_DETAIL_STRINGS,
  PAYMENT_HISTORY_STRINGS,
} from '../../src/constants';
import type { OrderDetailView } from '../../src/types';
import { createFakeApi, errorResponse, jsonResponse, renderWithApi } from '../utils/fakeApi';
import type { FakeRequest } from '../utils/fakeApi';
import {
  FULL_ORDER_PERMISSIONS,
  ORDER_ID,
  WORKSPACE_ID,
  buildOrderDetail,
  buildOrderTarget,
} from '../utils/orderFixtures';

const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const MEMBER_ID = '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1';
const TOTAL_MINOR = 110790;

type StoredEntry = {
  id: string;
  kind: 'payment' | 'refund';
  amountMinor: number;
  method: string;
  reference: string | null;
  recordedAt: string;
};

/** The recorded entry as the ledger endpoints return it. */
function publicEntry(entry: StoredEntry) {
  return { ...entry, orderId: ORDER_ID, recordedByMemberId: MEMBER_ID };
}

/**
 * A small synthetic ledger server for the card tests: it applies the real ledger rules from the contracts
 * package (overpayment, refund above net, derived status) and keeps idempotent replays, so the card is driven
 * by answers a server could actually give. No money moves; this is only an in-memory list.
 */
function createLedgerServer(seed: StoredEntry[] = []) {
  const entries = [...seed];
  const keys = new Map<string, { entryId: string; fingerprint: string }>();
  let sequence = seed.length;

  /** The ledger position for the stored entries. */
  function position() {
    return {
      paymentStatus: derivePaymentStatus(TOTAL_MINOR, entries),
      totalMinor: TOTAL_MINOR,
      ...summarizeLedger(entries),
      remainingMinor: remainingMinor(TOTAL_MINOR, entries),
    };
  }

  /** Answers one request the way the order endpoints do. */
  function respond(request: FakeRequest): Response {
    if (request.method === 'GET' && request.path === `${BASE_PATH}/payment-history`) {
      const items = [...entries].reverse().map((entry) => {
        const { reference: _reference, ...item } = entry;
        return { ...item, recordedByMemberId: MEMBER_ID };
      });
      return jsonResponse({ items, nextCursor: null });
    }
    const kind = request.path === `${BASE_PATH}/payments` ? 'payment' : 'refund';
    const body = request.body as { amountMinor: number; method: string; reference?: string };
    const fingerprint = JSON.stringify({ kind, body });
    const known = keys.get(request.idempotencyKey ?? '');
    if (known) {
      const entry = entries.find((candidate) => candidate.id === known.entryId)!;
      return known.fingerprint === fingerprint
        ? jsonResponse({ entry: publicEntry(entry), ledger: position() }, 200)
        : errorResponse(409, 'idempotency_conflict', 'Key reused.');
    }
    try {
      assertLedgerEntryAllowed(TOTAL_MINOR, entries, { kind, amountMinor: body.amountMinor });
    } catch (error) {
      return errorResponse(422, 'validation_failed', 'Check the form.', {
        amountMinor: (error as Error).message,
      });
    }
    sequence += 1;
    const entry: StoredEntry = {
      id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
      kind,
      amountMinor: body.amountMinor,
      method: body.method,
      reference: body.reference ?? null,
      recordedAt: `2026-12-02T11:00:0${sequence}.000Z`,
    };
    entries.push(entry);
    keys.set(request.idempotencyKey ?? '', { entryId: entry.id, fingerprint });
    return jsonResponse({ entry: publicEntry(entry), ledger: position() }, 201);
  }

  return { entries, respond };
}

/** An order whose summary equals the given ledger entries, as the server's detail would report it. */
function orderWith(
  entries: readonly Pick<StoredEntry, 'kind' | 'amountMinor'>[],
  overrides: Partial<OrderDetailView> = {}
): OrderDetailView {
  const { paidMinor, refundedMinor, netMinor } = summarizeLedger(entries);
  return buildOrderDetail({
    paymentStatus: derivePaymentStatus(TOTAL_MINOR, entries),
    payment: {
      paidMinor,
      refundedMinor,
      netPaidMinor: netMinor,
      remainingMinor: remainingMinor(TOTAL_MINOR, entries),
    },
    ...overrides,
  });
}

const ADVANCE: StoredEntry = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'payment',
  amountMinor: 50000,
  method: 'upi',
  reference: 'TEST-ONLY-ADVANCE',
  recordedAt: '2026-12-02T10:00:00.000Z',
};

describe('PaymentCard', () => {
  it('shows the server summary as given and does not read history until it is asked for', async () => {
    const server = createLedgerServer([ADVANCE]);
    const api = createFakeApi(server.respond);

    await renderWithApi(
      <PaymentCard
        order={orderWith([ADVANCE])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );

    expect(screen.getByTestId('payment-paid')).toHaveTextContent(/₹500\.00$/);
    expect(screen.getByTestId('payment-refunded')).toHaveTextContent(/₹0\.00$/);
    expect(screen.getByTestId('payment-net')).toHaveTextContent(/₹500\.00$/);
    expect(screen.getByTestId('payment-remaining')).toHaveTextContent(/₹607\.90$/);
    expect(screen.getByTestId('ledger-payment-form')).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-form')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);

    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
    expect(api.requests).toEqual([
      expect.objectContaining({ method: 'GET', path: `${BASE_PATH}/payment-history` }),
    ]);
    expect(screen.getByText(PAYMENT_HISTORY_STRINGS.hide)).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY-ADVANCE')).toBeNull();
  });

  it('records a partial payment and refreshes the open history with the new entry, confirming only after the server answers', async () => {
    const server = createLedgerServer();
    const api = createFakeApi(server.respond);

    await renderWithApi(
      <PaymentCard
        order={orderWith([])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    await waitFor(() => expect(screen.getByText(PAYMENT_HISTORY_STRINGS.empty)).toBeOnTheScreen());

    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '500');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() => expect(screen.getByTestId('ledger-payment-recorded')).toBeOnTheScreen());
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());
    expect(screen.queryByText(PAYMENT_HISTORY_STRINGS.empty)).toBeNull();
    const post = api.requests.find((request) => request.method === 'POST');
    expect(post).toMatchObject({
      path: `${BASE_PATH}/payments`,
      body: { amountMinor: 50000, method: 'upi' },
    });
    expect(post?.idempotencyKey).toEqual(expect.any(String));
    expect(server.entries).toHaveLength(1);
    expect(server.entries[0]).toMatchObject({ kind: 'payment', amountMinor: 50000 });
  });

  it('records a partial refund against the net paid and lists it above the payment', async () => {
    const server = createLedgerServer([ADVANCE]);
    const api = createFakeApi(server.respond);

    await renderWithApi(
      <PaymentCard
        order={orderWith([ADVANCE])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );
    await fireEvent.press(screen.getByText(PAYMENT_HISTORY_STRINGS.show));
    await waitFor(() => expect(screen.getByText('Payment · UPI')).toBeOnTheScreen());

    await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '200');
    await fireEvent.press(screen.getByTestId('ledger-refund-submit'));

    await waitFor(() => expect(screen.getByText('Refund · UPI')).toBeOnTheScreen());
    expect(screen.getByTestId('ledger-refund-recorded')).toBeOnTheScreen();
    const entryLabels = screen
      .getAllByText(/^(Payment|Refund) · /)
      .map((node) => String(node.props.children.join('')));
    expect(entryLabels[0]).toContain('Refund');
    expect(server.entries.map((entry) => entry.kind)).toEqual(['payment', 'refund']);
  });

  it('refuses a refund above the net paid before sending anything', async () => {
    const server = createLedgerServer([ADVANCE]);
    const api = createFakeApi(server.respond);

    await renderWithApi(
      <PaymentCard
        order={orderWith([ADVANCE])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );
    await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '500.01');
    await fireEvent.press(screen.getByTestId('ledger-refund-submit'));

    expect(
      screen.getByText('This is more than the ₹500.00 received that can be refunded.')
    ).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
    expect(server.entries).toHaveLength(1);
  });

  it('shows no refund form for an unpaid order', async () => {
    const api = createFakeApi(() => jsonResponse({}));

    await renderWithApi(
      <PaymentCard
        order={orderWith([])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );

    expect(screen.getByTestId('ledger-payment-form')).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-unavailable')).toBeOnTheScreen();
    expect(screen.getByText(LEDGER_FORM_STRINGS.refund.empty)).toBeOnTheScreen();
  });

  it('shows no payment form for a fully paid order but still offers a refund', async () => {
    const api = createFakeApi(() => jsonResponse({}));
    const paid = [{ kind: 'payment' as const, amountMinor: TOTAL_MINOR }];

    await renderWithApi(
      <PaymentCard
        order={orderWith(paid)}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );

    expect(screen.getByTestId('ledger-payment-unavailable')).toBeOnTheScreen();
    expect(screen.getByText(LEDGER_FORM_STRINGS.payment.empty)).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-form')).toBeOnTheScreen();
  });

  it('explains a closed order for payments while still offering a refund of money already received', async () => {
    const api = createFakeApi(() => jsonResponse({}));
    const received = [{ kind: 'payment' as const, amountMinor: 50000 }];

    await renderWithApi(
      <PaymentCard
        order={orderWith(received, { status: 'cancelled' })}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );

    expect(screen.getByText(ORDER_DETAIL_STRINGS.closedOrderPayment)).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-form')).toBeOnTheScreen();
  });

  it('shows the role note instead of a refund form when only payments may be recorded', async () => {
    const api = createFakeApi(() => jsonResponse({}));
    const permissions = ['orders.read', 'orders.recordPayment'] as const;

    await renderWithApi(
      <PaymentCard
        order={orderWith([ADVANCE])}
        permissions={permissions}
        target={buildOrderTarget({ permissions })}
      />,
      api
    );

    expect(screen.getByTestId('ledger-payment-form')).toBeOnTheScreen();
    expect(screen.getByTestId('ledger-refund-unavailable')).toBeOnTheScreen();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.ledgerRoleNote)).toBeOnTheScreen();
  });

  it('shows the server amount message and no confirmation when the server refuses an overpayment', async () => {
    const api = createFakeApi(() =>
      errorResponse(422, 'validation_failed', 'Check the form.', {
        amountMinor: 'Payment exceeds the remaining order amount.',
      })
    );

    await renderWithApi(
      <PaymentCard
        order={orderWith([ADVANCE])}
        permissions={FULL_ORDER_PERMISSIONS}
        target={buildOrderTarget()}
      />,
      api
    );
    await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '100');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));

    await waitFor(() =>
      expect(screen.getByText('Payment exceeds the remaining order amount.')).toBeOnTheScreen()
    );
    expect(screen.queryByTestId('ledger-payment-recorded')).toBeNull();
  });
});
