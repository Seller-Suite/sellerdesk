import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';

import { ReturnStockRecord } from '../../src/components/returnStockRecord';
import {
  ORDER_DETAIL_STRINGS,
  RESTOCK_FORM_STRINGS,
  RETURN_POSITION_STRINGS,
} from '../../src/constants';
import { createFakeApi, errorResponse, jsonResponse, renderWithApi } from '../utils/fakeApi';
import {
  buildOrderDetail,
  buildOrderItem,
  buildOrderTarget,
  buildRestockResult,
  buildReturnPosition,
  buildReturnPositionLine,
  LINE_ID,
  ORDER_ID,
  SECOND_LINE_ID,
  WORKSPACE_ID,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const POSITION_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/return-position`;
const PERMISSIONS = [...TARGET.permissions];
const ORDER = buildOrderDetail({
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  items: [
    buildOrderItem({ lineId: LINE_ID, quantity: 2 }),
    buildOrderItem({ lineId: SECOND_LINE_ID, productName: 'TEST-ONLY Shirt', quantity: 1 }),
  ],
});

/** Renders the record for the given order over an API that answers the position endpoint. */
function renderRecord(
  respond: Parameters<typeof createFakeApi>[0],
  order = ORDER,
  permissions = PERMISSIONS
) {
  const api = createFakeApi(respond);
  return {
    api,
    rendered: renderWithApi(
      <ReturnStockRecord order={order} permissions={permissions} target={TARGET} />,
      api
    ),
  };
}

describe('ReturnStockRecord', () => {
  it('shows what shipped and what a restock put back for each line, from the server record', async () => {
    const { api, rendered } = renderRecord(() =>
      jsonResponse(
        buildReturnPosition({
          restockOpen: true,
          lines: [
            buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 1 }),
            buildReturnPositionLine({ orderItemId: SECOND_LINE_ID, deductedQuantity: 1 }),
          ],
        })
      )
    );
    await rendered;

    await waitFor(() => expect(screen.getByTestId('return-stock-record')).toBeOnTheScreen());
    expect(api.requests[0]).toMatchObject({ method: 'GET', path: POSITION_PATH });
    expect(screen.getByText('Shipped 2 · 1 of 2 back on the shelf')).toBeOnTheScreen();
    expect(
      screen.getByText(`Shipped 1 · ${RETURN_POSITION_STRINGS.notRestocked}`)
    ).toBeOnTheScreen();
    expect(screen.queryByTestId(`restock-quantity-${LINE_ID}`)).toBeNull();
    expect(screen.getByTestId(`restock-quantity-${SECOND_LINE_ID}`)).toBeOnTheScreen();
    expect(screen.getByText(RETURN_POSITION_STRINGS.closeFirstNote)).toBeOnTheScreen();
  });

  it('keeps the restock confirmation on screen after restocking the last open line removes the form', async () => {
    let restocked = false;
    const { api, rendered } = renderRecord((request) => {
      if (request.method === 'POST') {
        restocked = true;
        return jsonResponse(buildRestockResult(2));
      }
      return jsonResponse(
        restocked
          ? buildReturnPosition({
              restockOpen: false,
              lines: [buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 2 })],
            })
          : buildReturnPosition({
              lines: [buildReturnPositionLine({ orderItemId: LINE_ID })],
            })
      );
    });
    await rendered;
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());

    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '2');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    await waitFor(() => expect(screen.queryByTestId('restock-form')).toBeNull());
    expect(screen.getByTestId('restock-recorded')).toHaveTextContent('Restocked 2 units.');
    expect(screen.getByText('Shipped 2 · 2 of 2 back on the shelf')).toBeOnTheScreen();
    expect(screen.getByText(RETURN_POSITION_STRINGS.allRestockedNote)).toBeOnTheScreen();
    expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it('keeps a refused restock on screen with the refreshed record when the form goes away', async () => {
    let restocked = false;
    const { rendered } = renderRecord((request) => {
      if (request.method === 'POST') {
        restocked = true;
        throw new TypeError('Network request failed');
      }
      return jsonResponse(
        restocked
          ? buildReturnPosition({
              restockOpen: false,
              lines: [buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 2 })],
            })
          : buildReturnPosition({ lines: [buildReturnPositionLine({ orderItemId: LINE_ID })] })
      );
    });
    await rendered;
    await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());

    await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '2');
    await fireEvent.press(screen.getByTestId('restock-submit'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    await waitFor(() => expect(screen.queryByTestId('restock-form')).toBeNull());
    expect(screen.getByTestId('restock-error')).toBeOnTheScreen();
    expect(screen.getByText(ORDER_DETAIL_STRINGS.unconfirmedChangeNote)).toBeOnTheScreen();
    expect(screen.getByText('Shipped 2 · 2 of 2 back on the shelf')).toBeOnTheScreen();
  });

  it('shows a loading line while the record is read', async () => {
    const { rendered } = renderRecord(() => new Promise<Response>(() => undefined));
    await rendered;

    expect(screen.getByTestId('return-stock-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('restock-form')).toBeNull();
  });

  it('offers no restock and says every line is done once all shipped lines have a restock', async () => {
    const { rendered } = renderRecord(() =>
      jsonResponse(
        buildReturnPosition({
          restockOpen: false,
          lines: [buildReturnPositionLine({ restockedQuantity: 2 })],
        })
      )
    );
    await rendered;

    await waitFor(() => expect(screen.getByTestId('return-stock-note')).toBeOnTheScreen());
    expect(screen.getByText(RETURN_POSITION_STRINGS.allRestockedNote)).toBeOnTheScreen();
    expect(screen.queryByTestId('restock-form')).toBeNull();
  });

  it.each([
    ['closed', RETURN_POSITION_STRINGS.closedNote],
    ['rejected', RETURN_POSITION_STRINGS.rejectedNote],
    ['approved', ORDER_DETAIL_STRINGS.noRestockNote],
  ] as const)('explains a %s return without offering a restock', async (returnStatus, note) => {
    const { rendered } = renderRecord(
      () => jsonResponse(buildReturnPosition({ returnStatus, restockOpen: false })),
      buildOrderDetail({ ...ORDER, returnStatus })
    );
    await rendered;

    await waitFor(() => expect(screen.getByText(note)).toBeOnTheScreen());
    expect(screen.queryByTestId('restock-form')).toBeNull();
  });

  it('shows no restock and no shipped figures when the stock record is inconsistent', async () => {
    const { rendered } = renderRecord(() =>
      jsonResponse(
        buildReturnPosition({
          ledger: 'inconsistent',
          restockOpen: false,
          lines: [buildReturnPositionLine({ deductedQuantity: 0 })],
        })
      )
    );
    await rendered;

    await waitFor(() =>
      expect(screen.getByText(RETURN_POSITION_STRINGS.inconsistent)).toBeOnTheScreen()
    );
    expect(screen.queryByTestId('restock-form')).toBeNull();
  });

  it('never shows a record read for another order version as current, and offers a reload instead of a restock', async () => {
    const { api, rendered } = renderRecord(() =>
      jsonResponse(buildReturnPosition({ orderVersion: 2, restockOpen: true }))
    );
    await rendered;

    await waitFor(() => expect(screen.getByTestId('return-stock-refreshing')).toBeOnTheScreen());
    expect(screen.queryByTestId('restock-form')).toBeNull();
    expect(screen.queryByTestId('return-stock-record')).toBeNull();

    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.reloadLabel));
    await waitFor(() => expect(api.requests).toHaveLength(2));
  });

  it('shows no stock figures when the server refuses the read, and no retry', async () => {
    const { rendered } = renderRecord(() => errorResponse(403, 'forbidden', 'Forbidden.'));
    await rendered;

    await waitFor(() => expect(screen.getByTestId('return-stock-unavailable')).toBeOnTheScreen());
    expect(screen.queryByTestId('return-stock-record')).toBeNull();
    expect(screen.queryByTestId('restock-form')).toBeNull();
  });

  it('shows a retry for a failed read and recovers when it succeeds', async () => {
    let calls = 0;
    const { rendered } = renderRecord(() => {
      calls += 1;
      return calls === 1
        ? errorResponse(500, 'internal_error', 'Server error.')
        : jsonResponse(buildReturnPosition());
    });
    await rendered;

    await waitFor(() => expect(screen.getByTestId('return-stock-error')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));
    await waitFor(() => expect(screen.getByTestId('return-stock-record')).toBeOnTheScreen());
  });

  it('leaves the restock review disabled for a member who may not restock', async () => {
    const { rendered } = renderRecord(() => jsonResponse(buildReturnPosition()), ORDER, [
      'orders.read',
    ]);
    await rendered;

    await waitFor(() => expect(screen.getByTestId('restock-submit')).toBeDisabled());
  });

  describe('verified restock', () => {
    const OPEN = buildReturnPosition({
      lines: [buildReturnPositionLine({ orderItemId: LINE_ID, deductedQuantity: 2 })],
    });
    const posts = (api: { requests: { method: string }[] }) =>
      api.requests.filter((request) => request.method === 'POST');

    /** Types a quantity for the first line and moves to the review. */
    async function reviewFirstLine(quantity = '1') {
      await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());
      await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), quantity);
      await fireEvent.press(screen.getByTestId('restock-submit'));
    }

    it('reads the position afresh before it sends, and sends only after that proof matches', async () => {
      const { api, rendered } = renderRecord((request) =>
        request.method === 'POST' ? jsonResponse(buildRestockResult(1)) : jsonResponse(OPEN)
      );
      await rendered;
      await reviewFirstLine();
      expect(api.requests).toHaveLength(1);

      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() => expect(posts(api)).toHaveLength(1));
      expect(api.requests.map((request) => request.method).slice(0, 3)).toEqual([
        'GET',
        'GET',
        'POST',
      ]);
    });

    it('hides the figures and locks the restock while a refresh is in flight', async () => {
      let hold = false;
      let release: (response: Response) => void = () => undefined;
      const { api, rendered } = renderRecord((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        return hold ? new Promise<Response>((resolve) => (release = resolve)) : jsonResponse(OPEN);
      });
      await rendered;
      await reviewFirstLine();

      hold = true;
      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() => expect(screen.getByTestId('return-stock-hidden')).toBeOnTheScreen());
      expect(screen.queryByTestId(`return-stock-line-${LINE_ID}`)).toBeNull();
      expect(screen.getByTestId('restock-hidden')).toBeOnTheScreen();
      expect(screen.queryByTestId('restock-confirm')).toBeNull();
      expect(screen.queryByTestId('restock-review')).toBeNull();
      expect(screen.queryByText('Shipped 2')).toBeNull();
      expect(screen.queryByText('TEST-ONLY Cotton Kurta: 1')).toBeNull();
      expect(posts(api)).toHaveLength(0);

      hold = false;
      await act(async () => release(jsonResponse(OPEN)));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
    });

    it('sends nothing when the proof read fails, hides the stale figures and retries independently', async () => {
      let reads = 0;
      const { api, rendered } = renderRecord((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        reads += 1;
        return reads === 2
          ? errorResponse(500, 'internal_error', 'Server error.')
          : jsonResponse(OPEN);
      });
      await rendered;
      await reviewFirstLine();

      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() =>
        expect(screen.getByText(RESTOCK_FORM_STRINGS.proofFailed)).toBeOnTheScreen()
      );
      expect(posts(api)).toHaveLength(0);
      expect(screen.getByTestId('return-stock-error')).toBeOnTheScreen();
      expect(screen.queryByTestId(`return-stock-line-${LINE_ID}`)).toBeNull();
      expect(screen.queryByTestId('restock-confirm')).toBeNull();
      expect(screen.queryByTestId('restock-review')).toBeNull();
      expect(screen.queryByTestId(`restock-quantity-${LINE_ID}`)).toBeNull();
      expect(screen.queryByText('Shipped 2')).toBeNull();

      await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));
      await waitFor(() =>
        expect(screen.getByTestId(`return-stock-line-${LINE_ID}`)).toBeOnTheScreen()
      );
      expect(posts(api)).toHaveLength(0);
      // The failed check dropped the review: the seller reviews again against the fresh record, then confirms.
      expect(screen.queryByTestId('restock-review')).toBeNull();
      await reviewFirstLine();
      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
    });

    it('sends nothing and drops the review when the fresh record changed the reviewed line', async () => {
      let reads = 0;
      const { api, rendered } = renderRecord((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        reads += 1;
        return jsonResponse(
          reads === 1
            ? OPEN
            : buildReturnPosition({
                lines: [
                  buildReturnPositionLine({
                    orderItemId: LINE_ID,
                    deductedQuantity: 2,
                    restockedQuantity: 1,
                  }),
                  buildReturnPositionLine({ orderItemId: SECOND_LINE_ID }),
                ],
              })
        );
      });
      await rendered;
      await reviewFirstLine();

      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() => expect(screen.queryByTestId('restock-review')).toBeNull());
      expect(screen.getByText(RESTOCK_FORM_STRINGS.changed)).toBeOnTheScreen();
      expect(posts(api)).toHaveLength(0);
    });

    it('sends nothing when the fresh record no longer has a restock open', async () => {
      let reads = 0;
      const { api, rendered } = renderRecord((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        reads += 1;
        return jsonResponse(reads === 1 ? OPEN : { ...OPEN, restockOpen: false });
      });
      await rendered;
      await reviewFirstLine();

      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() => expect(screen.queryByTestId('restock-form')).toBeNull());
      expect(posts(api)).toHaveLength(0);
    });

    it('sends nothing for a callback that returns after the visit ended', async () => {
      let hold = false;
      let release: (response: Response) => void = () => undefined;
      const { api, rendered } = renderRecord((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        return hold ? new Promise<Response>((resolve) => (release = resolve)) : jsonResponse(OPEN);
      });
      const { unmount } = await rendered;
      await reviewFirstLine();
      hold = true;
      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(api.requests).toHaveLength(2));

      await unmount();
      await act(async () => release(jsonResponse(OPEN)));

      expect(posts(api)).toHaveLength(0);
    });

    it('sends nothing when the permission is lost while the proof is being read', async () => {
      let hold = false;
      let release: (response: Response) => void = () => undefined;
      const handle: { setPermissions: (next: readonly string[]) => void } = {
        setPermissions: () => undefined,
      };
      const api = createFakeApi((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        return hold ? new Promise<Response>((resolve) => (release = resolve)) : jsonResponse(OPEN);
      });
      /** Holds the permissions so the test can change them while the proof is in flight. */
      function Harness() {
        const [permissions, setPermissions] = useState<readonly string[]>(PERMISSIONS);
        handle.setPermissions = setPermissions;
        return (
          <ReturnStockRecord
            order={ORDER}
            permissions={permissions as typeof PERMISSIONS}
            target={TARGET}
          />
        );
      }
      await renderWithApi(<Harness />, api);
      await reviewFirstLine();
      hold = true;
      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(api.requests).toHaveLength(2));

      await act(async () => handle.setPermissions(['orders.read']));
      await act(async () => release(jsonResponse(OPEN)));

      expect(posts(api)).toHaveLength(0);
    });

    it('locks the whole detail through onAccessLost when the proof is refused, and sends nothing', async () => {
      let reads = 0;
      const onAccessLost = jest.fn();
      const api = createFakeApi((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        reads += 1;
        return reads === 1 ? jsonResponse(OPEN) : errorResponse(403, 'forbidden', 'No.');
      });
      await renderWithApi(
        <ReturnStockRecord
          onAccessLost={onAccessLost}
          order={ORDER}
          permissions={PERMISSIONS}
          target={TARGET}
        />,
        api
      );
      await reviewFirstLine();

      await fireEvent.press(screen.getByTestId('restock-confirm'));

      await waitFor(() => expect(screen.getByTestId('return-stock-unavailable')).toBeOnTheScreen());
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(posts(api)).toHaveLength(0);
      expect(screen.queryByTestId('restock-form')).toBeNull();
    });

    it('never dispatches an old review through a Confirm kept from before Back and a new quantity, for the same order and cap', async () => {
      const { api, rendered } = renderRecord((request) =>
        request.method === 'POST' ? jsonResponse(buildRestockResult(2)) : jsonResponse(OPEN)
      );
      await rendered;
      await reviewFirstLine('1');
      const staleConfirm = screen.getByTestId('restock-confirm');

      await fireEvent.press(screen.getByTestId('restock-back'));
      await fireEvent.changeText(screen.getByTestId(`restock-quantity-${LINE_ID}`), '2');
      await fireEvent.press(screen.getByTestId('restock-submit'));
      const readsBefore = api.requests.length;
      await fireEvent.press(staleConfirm);

      expect(api.requests).toHaveLength(readsBefore);
      expect(posts(api)).toHaveLength(0);

      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
      expect(posts(api)[0]).toMatchObject({
        body: { lines: [{ orderItemId: LINE_ID, quantity: 2 }] },
      });
    });

    it('sends and reads nothing from a Confirm kept from before the proof was refused', async () => {
      let reads = 0;
      const onAccessLost = jest.fn();
      const api = createFakeApi((request) => {
        if (request.method === 'POST') return jsonResponse(buildRestockResult(1));
        reads += 1;
        return reads === 1 ? jsonResponse(OPEN) : errorResponse(403, 'forbidden', 'No.');
      });
      await renderWithApi(
        <ReturnStockRecord
          onAccessLost={onAccessLost}
          order={ORDER}
          permissions={PERMISSIONS}
          target={TARGET}
        />,
        api
      );
      await reviewFirstLine();
      const keptConfirm = screen.getByTestId('restock-confirm');
      await fireEvent.press(keptConfirm);
      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      const requestsAtLoss = api.requests.length;

      await fireEvent.press(keptConfirm);

      expect(api.requests).toHaveLength(requestsAtLoss);
      expect(posts(api)).toHaveLength(0);
    });

    it('fails an offline Confirm at once, writes nothing when the connection returns, and a new deliberate Confirm works', async () => {
      const { api, rendered } = renderRecord((request) =>
        request.method === 'POST' ? jsonResponse(buildRestockResult(1)) : jsonResponse(OPEN)
      );
      await rendered;
      await reviewFirstLine('1');
      const keptConfirm = screen.getByTestId('restock-confirm');
      const readsBefore = api.requests.length;

      onlineManager.setOnline(false);
      try {
        await fireEvent.press(keptConfirm);
        await waitFor(() =>
          expect(screen.getByText(RESTOCK_FORM_STRINGS.proofFailed)).toBeOnTheScreen()
        );
        expect(api.requests).toHaveLength(readsBefore);
        expect(screen.queryByTestId('restock-review')).toBeNull();
      } finally {
        await act(async () => onlineManager.setOnline(true));
      }

      await fireEvent.press(keptConfirm);
      await waitFor(() => expect(screen.getByTestId('restock-form')).toBeOnTheScreen());
      expect(posts(api)).toHaveLength(0);

      await reviewFirstLine('1');
      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
    });

    it('conceals every figure, hint and review while the cached record is paused offline, and shows them again once it settles', async () => {
      const { api, rendered } = renderRecord((request) =>
        request.method === 'POST' ? jsonResponse(buildRestockResult(1)) : jsonResponse(OPEN)
      );
      const { queryClient } = await rendered;
      await reviewFirstLine('1');
      expect(screen.getByTestId('restock-review')).toBeOnTheScreen();

      onlineManager.setOnline(false);
      try {
        await act(async () => {
          void queryClient.refetchQueries({ queryKey: ['orders', 'return-position'] });
        });

        await waitFor(() => expect(screen.getByTestId('return-stock-hidden')).toBeOnTheScreen());
        expect(screen.queryByTestId(`return-stock-line-${LINE_ID}`)).toBeNull();
        expect(screen.queryByTestId('restock-review')).toBeNull();
        expect(screen.queryByTestId('restock-confirm')).toBeNull();
        expect(screen.queryByText('Shipped 2')).toBeNull();
        expect(screen.queryByText('TEST-ONLY Cotton Kurta: 1')).toBeNull();
      } finally {
        await act(async () => onlineManager.setOnline(true));
      }

      await waitFor(() =>
        expect(screen.getByTestId(`return-stock-line-${LINE_ID}`)).toBeOnTheScreen()
      );
      expect(posts(api)).toHaveLength(0);
    });

    it('sends one request when confirm is pressed twice while the first is still pending', async () => {
      let release: (response: Response) => void = () => undefined;
      const { api, rendered } = renderRecord((request) =>
        request.method === 'POST'
          ? new Promise<Response>((resolve) => (release = resolve))
          : jsonResponse(OPEN)
      );
      await rendered;
      await reviewFirstLine();

      await fireEvent.press(screen.getByTestId('restock-confirm'));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
      await fireEvent.press(screen.getByTestId('restock-confirm'));

      expect(screen.getByTestId('restock-confirm')).toBeDisabled();
      expect(posts(api)).toHaveLength(1);
      await act(async () => release(jsonResponse(buildRestockResult(1))));
    });
  });
});
