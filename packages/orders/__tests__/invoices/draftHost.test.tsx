import { ApiError, createApiClient } from '@repo/api-client';
import type { ActorBoundInvoiceDraftResponse, InvoiceDraftOrder } from '@repo/contracts';
import { act, render, screen, waitFor } from '@testing-library/react-native';

import {
  InvoiceDraftHost,
  type DraftHostProof,
  type InvoiceDraftHostBinding,
} from '../../src/invoices/draft/invoiceDraftHost';
import { buildOrderDetail, ORDER_ID, WORKSPACE_ID, USER_ID } from '../utils/orderFixtures';

const client = createApiClient('https://example.invalid', {
  fetch: async () => {
    throw new Error('synthetic only');
  },
});
const identity = {
  client,
  orderId: ORDER_ID,
  workspaceId: WORKSPACE_ID,
  userId: USER_ID,
  sessionId: 'synthetic-session',
  memberId: '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1',
};
const newProof = (epoch: number, override: Partial<typeof identity> = {}): DraftHostProof =>
  Object.freeze({
    identity: Object.freeze({ ...identity, ...override }),
    permissions: ['orders.read'] as const,
    epoch,
  });
const fullOrder = buildOrderDetail({ notes: 'PRIVATE-NOTE-CANARY' });
const projectedOrder: InvoiceDraftOrder = {
  id: fullOrder.id,
  version: fullOrder.version,
  orderNumber: fullOrder.orderNumber,
  currency: fullOrder.currency,
  status: fullOrder.status,
  paymentStatus: fullOrder.paymentStatus,
  totals: fullOrder.totals,
  payment: fullOrder.payment,
  items: fullOrder.items.map(
    ({
      lineId,
      productName,
      variantLabel,
      quantity,
      unitPriceMinor,
      taxBasisPoints,
      discountMinor,
      grossMinor,
      netMinor,
      taxMinor,
      totalMinor,
    }) => ({
      lineId,
      productName,
      variantLabel,
      quantity,
      unitPriceMinor,
      taxBasisPoints,
      discountMinor,
      grossMinor,
      netMinor,
      taxMinor,
      totalMinor,
    })
  ),
};
const answer: ActorBoundInvoiceDraftResponse = {
  memberId: identity.memberId,
  workspaceId: WORKSPACE_ID,
  order: projectedOrder,
};
function fixture() {
  let proof: DraftHostProof | null = newProof(1);
  const listeners = new Set<() => void>();
  const read = jest.fn(
    async (
      expected: DraftHostProof,
      _control: { signal: AbortSignal; isCurrent: () => boolean }
    ) => ({ ...answer, memberId: expected.identity.memberId })
  );
  const change = (next: DraftHostProof | null) => {
    proof = next;
    listeners.forEach((listener) => listener());
  };
  const refuse = jest.fn((original: DraftHostProof, _status: number) => {
    const a = original.identity;
    const b = proof?.identity;
    if (
      b &&
      a.client === b.client &&
      a.sessionId === b.sessionId &&
      a.userId === b.userId &&
      a.memberId === b.memberId &&
      a.workspaceId === b.workspaceId
    )
      change(null);
  });
  const binding: InvoiceDraftHostBinding = {
    getSnapshot: () => proof,
    isCurrent: (expected) => proof === expected,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read,
    refuse,
  };
  return { binding, read, refuse, change };
}

describe('unmounted actor-attested invoice preview host', () => {
  it('does not read without a bound authority or matching order', async () => {
    const { binding, read } = fixture();
    const view = await render(<InvoiceDraftHost orderId={ORDER_ID} />);
    expect(screen.getByTestId('invoice-draft-host-unavailable')).toBeTruthy();
    await view.rerender(<InvoiceDraftHost orderId="wrong" binding={binding} />);
    expect(read).not.toHaveBeenCalled();
  });
  it('renders the existing internal preview only for exact actor-attested order detail', async () => {
    const { binding, read } = fixture();
    await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
    expect(await screen.findByTestId('invoice-draft-preview')).toBeTruthy();
    expect(screen.queryByText('PRIVATE-NOTE-CANARY')).toBeNull();
    expect(read).toHaveBeenCalledWith(
      binding.getSnapshot(),
      expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) })
    );
  });
  it('rejects wrong actor attestation even with a valid order', async () => {
    const { binding, read } = fixture();
    read.mockResolvedValueOnce({ ...answer, memberId: 'wrong' });
    await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  });
  it('rejects unexpected private fields and inconsistent projected amounts without reconstructing full order', async () => {
    for (const order of [
      fullOrder,
      {
        ...projectedOrder,
        totals: { ...projectedOrder.totals, totalMinor: projectedOrder.totals.totalMinor + 1 },
      },
    ]) {
      const { binding, read } = fixture();
      read.mockResolvedValueOnce({ ...answer, order });
      const view = await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
      expect(screen.queryByText('PRIVATE-NOTE-CANARY')).toBeNull();
      await view.unmount();
    }
  });
  it('retired event-time dispatch proof is false after ABA, and late old result cannot republish', async () => {
    const { binding, read, change } = fixture();
    let resolve!: (value: typeof answer) => void;
    read.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const old = read.mock.calls[0]![1];
    expect(old.isCurrent()).toBe(true);
    await act(async () => {
      change(null);
      change(newProof(2));
      expect(old.isCurrent()).toBe(false);
    });
    expect(await screen.findByTestId('invoice-draft-preview')).toBeTruthy();
    await act(async () => resolve(answer));
    expect(old.signal.aborted).toBe(true);
    expect(screen.getByTestId('invoice-draft-preview')).toBeTruthy();
  });
  it('late refusal of a retired opening hides a newer same-auth preview through the binding latch', async () => {
    const { binding, read, refuse, change } = fixture();
    let reject!: (error: unknown) => void;
    read.mockReturnValueOnce(
      new Promise((_done, fail) => {
        reject = fail;
      })
    );
    await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const old = read.mock.calls[0]![0];
    await act(async () => {
      change(newProof(2));
    });
    expect(await screen.findByTestId('invoice-draft-preview')).toBeTruthy();
    await act(async () => reject(new ApiError(403, 'unknown_error', 'Request failed')));
    expect(refuse).toHaveBeenCalledWith(old, 403);
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
    expect(screen.getByTestId('invoice-draft-host-unavailable')).toBeTruthy();
  });
  it.each([
    { sessionId: 'different-session' },
    { memberId: '9e8d7c6b-5a49-4837-8271-6059c4d3e2f2' },
  ])(
    'late refusal of retired different actor cannot clear its replacement %j',
    async (override) => {
      const { binding, read, refuse, change } = fixture();
      let reject!: (error: unknown) => void;
      read.mockReturnValueOnce(
        new Promise((_done, fail) => {
          reject = fail;
        })
      );
      await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      const old = read.mock.calls[0]![0];
      await act(async () => {
        change(newProof(2, override));
      });
      expect(await screen.findByTestId('invoice-draft-preview')).toBeTruthy();
      await act(async () => reject(new ApiError(403, 'unknown_error', 'Request failed')));
      expect(refuse).toHaveBeenCalledWith(old, 403);
      expect(screen.getByTestId('invoice-draft-preview')).toBeTruthy();
    }
  );
  it('fails closed locally if trusted same-authority refusal callback throws', async () => {
    const { binding, read, refuse, change } = fixture();
    refuse.mockImplementationOnce(() => {
      throw new Error('synthetic refusal failed');
    });
    let reject!: (error: unknown) => void;
    read.mockReturnValueOnce(
      new Promise((_done, fail) => {
        reject = fail;
      })
    );
    await render(<InvoiceDraftHost orderId={ORDER_ID} binding={binding} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await act(async () => {
      change(newProof(2));
    });
    expect(await screen.findByTestId('invoice-draft-preview')).toBeTruthy();
    await act(async () => reject(new ApiError(403, 'unknown_error', 'Request failed')));
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  });
});
