import { createApiClient } from '@repo/api-client';
import { act, render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { InvoiceDraftPreviewPanel } from '../../src/invoices/draft/invoiceDraftPreview';
import {
  createInvoiceDraftReadController,
  type InvoiceDraftOpening,
} from '../../src/invoices/draft/model';
import { buildOrderDetail, ORDER_ID, USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

const identity = {
  client: createApiClient('https://example.invalid'),
  sessionId: 'test-session',
  userId: USER_ID,
  memberId: '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1',
  workspaceId: WORKSPACE_ID,
  orderId: ORDER_ID,
};

const FORBIDDEN_ISSUED_OR_SHARED_COPY = [
  /invoice number/i,
  /invoice date/i,
  /issued on/i,
  /sent on/i,
  /delivered/i,
  /download/i,
  /\bPDF\b/,
  /\bshare\b/i,
  /\bsend\b/i,
  /\bGST(IN)?\b/,
];

/** Runs the panel at a synthetic window width and restores the window size afterwards. */
async function withWidth(width: number, run: () => Promise<void>) {
  const dimensions = Dimensions.get('window');
  const mock = jest.spyOn(Dimensions, 'get').mockReturnValue({ ...dimensions, width });
  try {
    await run();
  } finally {
    mock.mockRestore();
  }
}

/** Asserts the screen makes no claim that an invoice exists, was sent or can be acted on. */
function expectNoIssuedOrSharedClaim() {
  expect(screen.queryByRole('button')).not.toBeOnTheScreen();
  for (const pattern of FORBIDDEN_ISSUED_OR_SHARED_COPY) {
    expect(screen.queryByText(pattern)).not.toBeOnTheScreen();
  }
}

describe('order-linked invoice draft preview journey (internal, not issued, not sent)', () => {
  it.each([390, 1280])(
    'states not issued and not sent next to the recorded order amounts at width %i',
    async (width) => {
      await withWidth(width, async () => {
        const controller = createInvoiceDraftReadController();
        const opening: InvoiceDraftOpening = controller.beginOpening(identity);
        const order = buildOrderDetail({
          paymentStatus: 'partially_paid',
          payment: {
            paidMinor: 50000,
            refundedMinor: 0,
            netPaidMinor: 50000,
            remainingMinor: 60790,
          },
        });
        expect(controller.publish(opening, ['orders.read'], order)).toBe(true);
        await render(<InvoiceDraftPreviewPanel opening={opening} source={controller.source} />);

        expect(screen.getByRole('header', { name: 'Invoice draft preview' })).toBeOnTheScreen();
        expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
        expect(screen.getByTestId('invoice-draft-not-sent')).toHaveTextContent(/^Not sent\./);
        expect(screen.getByText('ORD-000123')).toBeOnTheScreen();
        expect(screen.getByText('₹1,107.90')).toBeOnTheScreen();
        expect(screen.getByTestId('invoice-draft-order-remaining')).toHaveTextContent(/₹607\.90$/);
        expect(screen.getByText(/not an invoice balance or payment request/)).toBeOnTheScreen();
        expectNoIssuedOrSharedClaim();
      });
    }
  );

  it.each([390, 1280])(
    'shows a neutral unavailable state at width %i with no order data or sent claim',
    async (width) => {
      await withWidth(width, async () => {
        const controller = createInvoiceDraftReadController();
        const opening = controller.beginOpening(identity);
        await render(<InvoiceDraftPreviewPanel opening={opening} source={controller.source} />);

        expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
        expect(screen.getByRole('header', { name: 'Invoice draft unavailable' })).toBeOnTheScreen();
        expect(screen.queryByTestId('invoice-draft-not-sent')).not.toBeOnTheScreen();
        expect(screen.queryByText('ORD-000123')).not.toBeOnTheScreen();
        expectNoIssuedOrSharedClaim();
      });
    }
  );

  it('withdraws the not-sent preview with the amounts when authority is retired or scope is refused', async () => {
    const controller = createInvoiceDraftReadController();
    const opening = controller.beginOpening(identity);
    const order = buildOrderDetail();
    expect(controller.publish(opening, ['orders.read'], order)).toBe(true);
    await render(<InvoiceDraftPreviewPanel opening={opening} source={controller.source} />);
    expect(screen.getByTestId('invoice-draft-not-sent')).toBeOnTheScreen();

    await act(() => controller.retire());
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    expect(screen.queryByTestId('invoice-draft-not-sent')).not.toBeOnTheScreen();
    expect(screen.queryByText('ORD-000123')).not.toBeOnTheScreen();

    // A member who lost orders.read cannot reopen a preview for the same order.
    let reopened = opening;
    await act(async () => {
      reopened = controller.beginOpening(identity);
    });
    await act(async () => {
      expect(controller.publish(reopened, [], order)).toBe(false);
    });
    expect(screen.queryByTestId('invoice-draft-preview')).not.toBeOnTheScreen();
  });

  it('refuses a stale preview whose order version is replaced by a newer authoritative read', async () => {
    const controller = createInvoiceDraftReadController();
    const first = controller.beginOpening(identity);
    expect(controller.publish(first, ['orders.read'], buildOrderDetail({ version: 3 }))).toBe(true);
    const result = await render(
      <InvoiceDraftPreviewPanel opening={first} source={controller.source} />
    );
    expect(screen.getByText('3')).toBeOnTheScreen();

    let second = first;
    await act(async () => {
      second = controller.beginOpening(identity);
    });
    await act(async () => {
      expect(controller.publish(first, ['orders.read'], buildOrderDetail({ version: 3 }))).toBe(
        false
      );
    });
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();

    await act(async () => {
      expect(controller.publish(second, ['orders.read'], buildOrderDetail({ version: 4 }))).toBe(
        true
      );
    });
    await result.rerender(<InvoiceDraftPreviewPanel opening={second} source={controller.source} />);
    expect(screen.getByText('4')).toBeOnTheScreen();
    expect(screen.queryByText('3')).not.toBeOnTheScreen();
  });
});
