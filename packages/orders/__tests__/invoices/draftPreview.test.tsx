import { createApiClient } from '@repo/api-client';
import { act, render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { InvoiceDraftPreviewPanel } from '../../src/invoices/draft/invoiceDraftPreview';
import {
  buildInvoiceDraftPreview,
  createInvoiceDraftReadController,
  readInvoiceDraftPreview,
  type InvoiceDraftOpening,
  type InvoiceDraftReadSnapshot,
  type InvoiceDraftReadSource,
} from '../../src/invoices/draft/model';
import {
  buildOrderDetail,
  buildOrderItem,
  ORDER_ID,
  USER_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

const opening: InvoiceDraftOpening = {
  client: createApiClient('https://example.invalid'),
  epoch: 1,
  sessionId: 'test-session',
  userId: USER_ID,
  memberId: '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1',
  workspaceId: WORKSPACE_ID,
  orderId: ORDER_ID,
};

function ready(
  overrides: Partial<Extract<InvoiceDraftReadSnapshot, { state: 'ready' }>> = {}
): InvoiceDraftReadSnapshot {
  return {
    state: 'ready',
    opening,
    permissions: ['orders.read'],
    order: buildOrderDetail(),
    ...overrides,
  };
}

function createSource(initial: InvoiceDraftReadSnapshot) {
  let current = initial;
  let epoch = opening.epoch;
  const listeners = new Set<() => void>();
  const source: InvoiceDraftReadSource = {
    getSnapshot: () => current,
    getEpoch: () => epoch,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    publish: (next: InvoiceDraftReadSnapshot) => {
      if (
        current.state === 'ready' &&
        (next.state !== 'ready' || !next.permissions.includes('orders.read'))
      )
        epoch += 1;
      current = next;
      listeners.forEach((listener) => listener());
    },
    listeners,
  };
}

describe('read-only invoice draft preview', () => {
  it('projects original order values, without any invented invoice or private contact identity', () => {
    const order = buildOrderDetail({ notes: 'Private order note' });
    const preview = buildInvoiceDraftPreview(order);
    expect(preview).toEqual({
      orderId: order.id,
      orderVersion: order.version,
      orderNumber: order.orderNumber,
      currency: 'INR',
      items: [
        {
          lineId: order.items[0]!.lineId,
          productName: 'TEST-ONLY Cotton Kurta',
          variantLabel: 'M / Blue',
          quantity: 2,
          unitPriceMinor: 49900,
          discountMinor: 0,
          taxMinor: 4990,
          totalMinor: 104790,
        },
      ],
      totals: order.totals,
      remainingMinor: 110790,
    });
    expect(JSON.stringify(preview)).not.toMatch(
      /Private order note|TEST-ONLY Recipient|2025550100|invoiceNumber|taxId|customerId/
    );
  });

  it.each([
    ['malformed body', null],
    ['extra server field', { ...buildOrderDetail(), internalNote: 'private' }],
    ['unsupported currency', { ...buildOrderDetail(), currency: 'USD' }],
    ['no lines', buildOrderDetail({ items: [] })],
    ['duplicate line', buildOrderDetail({ items: [buildOrderItem(), buildOrderItem()] })],
    ['line mismatch', buildOrderDetail({ items: [buildOrderItem({ totalMinor: 1 })] })],
    [
      'line invalid discount',
      buildOrderDetail({ items: [buildOrderItem({ discountMinor: 99999 })] }),
    ],
    ['gross mismatch', buildOrderDetail({ items: [buildOrderItem({ grossMinor: 1 })] })],
    ['net mismatch', buildOrderDetail({ items: [buildOrderItem({ netMinor: 1 })] })],
    ['tax mismatch', buildOrderDetail({ items: [buildOrderItem({ taxMinor: 1 })] })],
    [
      'totals mismatch',
      buildOrderDetail({ totals: { ...buildOrderDetail().totals, totalMinor: 2 } }),
    ],
    [
      'discount mismatch',
      buildOrderDetail({ totals: { ...buildOrderDetail().totals, discountMinor: 2 } }),
    ],
    [
      'tax total mismatch',
      buildOrderDetail({ totals: { ...buildOrderDetail().totals, taxMinor: 2 } }),
    ],
    [
      'subtotal mismatch',
      buildOrderDetail({ totals: { ...buildOrderDetail().totals, subtotalMinor: 2 } }),
    ],
    [
      'ledger mismatch',
      buildOrderDetail({
        payment: { paidMinor: 1, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 110790 },
      }),
    ],
    [
      'overpaid with clamped remaining',
      buildOrderDetail({
        paymentStatus: 'paid',
        payment: { paidMinor: 110791, refundedMinor: 0, netPaidMinor: 110791, remainingMinor: 0 },
      }),
    ],
    ['payment status mismatch', buildOrderDetail({ paymentStatus: 'paid' })],
    [
      'remaining mismatch',
      buildOrderDetail({
        payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 1 },
      }),
    ],
  ])('refuses %s', (_label, body) => {
    expect(buildInvoiceDraftPreview(body)).toBeNull();
  });

  it('uses the exact terminal order remaining amount rather than inferring an unpaid invoice', () => {
    expect(
      buildInvoiceDraftPreview(
        buildOrderDetail({
          status: 'cancelled',
          payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 0 },
        })
      )?.remainingMinor
    ).toBe(0);
  });

  it.each([
    ['fully refunded', 'processing', 'refunded', 50000, 50000, 0, 110790],
    ['cancelled and refunded', 'cancelled', 'refunded', 50000, 50000, 0, 0],
    ['cancelled partially paid', 'cancelled', 'partially_paid', 50000, 0, 50000, 0],
    ['paid after refund cycles', 'processing', 'paid', 160790, 50000, 110790, 0],
  ] as const)(
    'accepts valid %s ledger status',
    (_label, status, paymentStatus, paidMinor, refundedMinor, netPaidMinor, remainingMinor) => {
      expect(
        buildInvoiceDraftPreview(
          buildOrderDetail({
            status,
            paymentStatus,
            payment: { paidMinor, refundedMinor, netPaidMinor, remainingMinor },
          })
        )?.remainingMinor
      ).toBe(remainingMinor);
    }
  );

  it('refuses absent, retired, mismatched or insufficient current authorization', () => {
    expect(readInvoiceDraftPreview({ state: 'unavailable' }, opening, opening.epoch)).toBeNull();
    expect(readInvoiceDraftPreview(ready(), { ...opening }, opening.epoch)).toBeNull();
    expect(
      readInvoiceDraftPreview(ready({ permissions: ['orders.create'] }), opening, opening.epoch)
    ).toBeNull();
    expect(
      readInvoiceDraftPreview(
        ready({ order: buildOrderDetail({ id: USER_ID }) }),
        opening,
        opening.epoch
      )
    ).toBeNull();
    for (const field of ['sessionId', 'userId', 'memberId', 'workspaceId', 'orderId'] as const) {
      const invalid = { ...opening, [field]: '' };
      expect(
        readInvoiceDraftPreview(ready({ opening: invalid }), invalid, invalid.epoch)
      ).toBeNull();
    }
  });

  it.each([390, 1280])('renders only review information at synthetic width %i', async (width) => {
    const dimensions = Dimensions.get('window');
    const mock = jest.spyOn(Dimensions, 'get').mockReturnValue({ ...dimensions, width });
    const { source } = createSource(
      ready({
        order: buildOrderDetail({
          paymentStatus: 'partially_paid',
          payment: {
            paidMinor: 50000,
            refundedMinor: 0,
            netPaidMinor: 50000,
            remainingMinor: 60790,
          },
        }),
      })
    );
    try {
      await render(<InvoiceDraftPreviewPanel opening={opening} source={source} />);
      expect(screen.getByRole('header', { name: 'Invoice draft preview' })).toBeOnTheScreen();
      expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
      expect(screen.getByText('ORD-000123')).toBeOnTheScreen();
      expect(screen.getByText('TEST-ONLY Cotton Kurta')).toBeOnTheScreen();
      expect(screen.getByText('INR')).toBeOnTheScreen();
      expect(screen.getByText('₹1,107.90')).toBeOnTheScreen();
      expect(screen.getByText('₹607.90')).toBeOnTheScreen();
      expect(screen.queryByText('TEST-ONLY Recipient')).not.toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    } finally {
      mock.mockRestore();
    }
  });

  it('immediately hides retired content and cannot reopen it with a stale same-member token', async () => {
    const { source, publish, listeners } = createSource(ready());
    const result = await render(<InvoiceDraftPreviewPanel opening={opening} source={source} />);
    expect(screen.getByTestId('invoice-draft-preview')).toBeOnTheScreen();
    await act(() => publish({ state: 'unavailable' }));
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY Cotton Kurta')).not.toBeOnTheScreen();
    const nextOpening = { ...opening, epoch: opening.epoch + 1 };
    await result.rerender(<InvoiceDraftPreviewPanel opening={nextOpening} source={source} />);
    await act(() => publish(ready()));
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    await act(() => publish(ready({ opening: nextOpening })));
    expect(screen.getByTestId('invoice-draft-preview')).toBeOnTheScreen();
    await result.unmount();
    expect(listeners.size).toBe(0);
  });

  it('rejects a same-act ABA even when a broken adapter returns the exact old snapshot object', async () => {
    const original = ready();
    const { source, publish } = createSource(original);
    await render(<InvoiceDraftPreviewPanel opening={opening} source={source} />);
    expect(screen.getByTestId('invoice-draft-preview')).toBeOnTheScreen();
    await act(() => {
      publish({ state: 'unavailable' });
      publish(original);
    });
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY Cotton Kurta')).not.toBeOnTheScreen();
  });

  it('controller refuses captured stale results after retirement and only permits a new exact opening', async () => {
    const controller = createInvoiceDraftReadController();
    const first = controller.beginOpening(opening);
    const order = buildOrderDetail();
    expect(controller.publish(first, ['orders.read'], order)).toBe(true);
    const result = await render(
      <InvoiceDraftPreviewPanel opening={first} source={controller.source} />
    );
    expect(screen.getByTestId('invoice-draft-preview')).toBeOnTheScreen();
    await act(() => {
      controller.retire();
      expect(controller.publish(first, ['orders.read'], order)).toBe(false);
    });
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    let second = first;
    await act(() => {
      second = controller.beginOpening(opening);
      expect(controller.publish(first, ['orders.read'], order)).toBe(false);
      expect(controller.publish(second, ['orders.read'], order)).toBe(true);
    });
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    await result.rerender(<InvoiceDraftPreviewPanel opening={second} source={controller.source} />);
    expect(screen.getByTestId('invoice-draft-preview')).toBeOnTheScreen();
    await act(() => {
      expect(controller.publish(second, [], order)).toBe(false);
      expect(controller.publish(second, ['orders.read'], order)).toBe(false);
    });
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
  });

  it('starts unavailable and hides failed/refused refreshed reads without caching a prior document', async () => {
    const { source, publish } = createSource({ state: 'unavailable' });
    await render(<InvoiceDraftPreviewPanel opening={opening} source={source} />);
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
    await act(() => publish(ready()));
    expect(screen.getByText('ORD-000123')).toBeOnTheScreen();
    await act(() => publish(ready({ permissions: [] })));
    expect(screen.queryByText('ORD-000123')).not.toBeOnTheScreen();
    expect(screen.getByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
  });
});
