import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, Platform } from 'react-native';

import { OrderStatusQuickEdit } from '@/orders/quickEdit/orderStatusQuickEdit';
import type { QuickEditOrderRow, QuickEditScope } from '@/orders/quickEdit/types';

import { buildRow, buildScope, buildWindow } from '../../utils/quickEditFixtures';

const PHONE_WIDTH = 390;
const TABLET_WIDTH = 800;
const LAPTOP_WIDTH = 1280;
const TRIGGER_NAME = 'Change status of order ORD-000001, currently New';

/** Sets the window width the size hook reads. */
function setWindowWidth(width: number) {
  Dimensions.set(buildWindow(width));
}

/** Renders the quick edit with an intent mock; props can be overridden per case. */
async function renderQuickEdit(
  props: {
    scope?: QuickEditScope | null;
    row?: QuickEditOrderRow;
    disabled?: boolean;
    onIntent?: jest.Mock;
  } = {}
) {
  const onIntent = props.onIntent ?? jest.fn();
  const element = (next: typeof props) => (
    <OrderStatusQuickEdit
      allowStepIntents
      disabled={next.disabled}
      onIntent={onIntent}
      row={next.row ?? buildRow()}
      scope={next.scope === undefined ? buildScope() : next.scope}
    />
  );
  const view = await render(element(props));
  return { onIntent, rerenderWith: (next: typeof props) => view.rerender(element(next)) };
}

describe('OrderStatusQuickEdit', () => {
  let platformReplacement: { restore: () => void } | undefined;

  beforeEach(() => setWindowWidth(PHONE_WIDTH));

  afterEach(async () => {
    await act(async () => {
      cleanup();
    });
    platformReplacement?.restore();
    platformReplacement = undefined;
    setWindowWidth(PHONE_WIDTH);
  });

  it('defaults to detail-only even when the member holds create permission', async () => {
    const onIntent = jest.fn();
    await render(
      <OrderStatusQuickEdit scope={buildScope()} row={buildRow()} onIntent={onIntent} />
    );
    await fireEvent.press(
      screen.getByRole('button', { name: 'Order status ORD-000001, currently New' })
    );
    expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
      'Open order details',
    ]);
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Open order details' }));
    expect(onIntent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'openDetail' }));
  });

  it('shows the status as a collapsed button named for the order', async () => {
    await renderQuickEdit();

    const trigger = screen.getByRole('button', { name: TRIGGER_NAME });

    expect(trigger).toBeOnTheScreen();
    expect(trigger.props.accessibilityState).toMatchObject({ disabled: false, expanded: false });
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('opens a phone sheet with the allowed steps, open-detail and a Close control', async () => {
    await renderQuickEdit();

    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));

    expect(
      screen.getByRole('button', { name: TRIGGER_NAME }).props.accessibilityState
    ).toMatchObject({
      expanded: true,
    });
    expect(screen.getByTestId('bottom-sheet-surface')).toBeOnTheScreen();
    expect(screen.getByText('Order ORD-000001 status')).toBeOnTheScreen();
    expect(screen.getByTestId('menu-items').props.accessibilityRole).toBe('menu');
    expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
      'Confirm order',
      'Cancel order',
      'Open order details',
    ]);
    expect(screen.getByRole('button', { name: 'Close' })).toBeOnTheScreen();
  });

  it('reports a confirm intent and closes the menu without any other effect', async () => {
    const { onIntent } = await renderQuickEdit();

    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Confirm order' }));

    expect(onIntent).toHaveBeenCalledTimes(1);
    expect(onIntent).toHaveBeenCalledWith({
      kind: 'applyAction',
      actionId: 'confirm',
      target: expect.objectContaining({
        userId: 'user-1',
        workspaceId: 'workspace-1',
        orderId: '11111111-1111-4111-8111-111111111111',
        status: 'new',
      }),
    });
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('reports start processing for a confirmed order', async () => {
    const { onIntent } = await renderQuickEdit({ row: buildRow({ status: 'confirmed' }) });

    await fireEvent.press(
      screen.getByRole('button', { name: 'Change status of order ORD-000001, currently Confirmed' })
    );
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Start processing' }));

    expect(onIntent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'applyAction', actionId: 'process' })
    );
  });

  it('marks cancel destructive and reports it only as a request that needs confirmation', async () => {
    const { onIntent } = await renderQuickEdit();

    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    expect(screen.getByText('Cancel order').props.className).toContain('text-destructive');
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Cancel order' }));

    expect(onIntent).toHaveBeenCalledTimes(1);
    expect(onIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'requestCancel',
        actionId: 'cancel',
        confirmation: 'required',
      })
    );
  });

  it('reports open-detail as its own intent', async () => {
    const { onIntent } = await renderQuickEdit();

    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Open order details' }));

    expect(onIntent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'openDetail' }));
  });

  it.each([
    ['a shipped order', buildRow({ status: 'shipped', fulfilmentStatus: 'shipped' }), 'Shipped'],
    [
      'a packed processing order',
      buildRow({ status: 'processing', fulfilmentStatus: 'packed' }),
      'Processing',
    ],
    ['a cancelled order', buildRow({ status: 'cancelled' }), 'Cancelled'],
  ])('offers only open-detail for %s', async (_label, row, statusLabel) => {
    await renderQuickEdit({ row });

    await fireEvent.press(
      screen.getByRole('button', {
        name: `Change status of order ORD-000001, currently ${statusLabel}`,
      })
    );

    expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
      'Open order details',
    ]);
  });

  it('offers only open-detail for an unknown status and for a member without orders.create', async () => {
    const unknown = { ...buildRow(), status: 'archived' } as unknown as QuickEditOrderRow;
    await renderQuickEdit({ row: unknown });
    await fireEvent.press(
      screen.getByRole('button', { name: 'Change status of order ORD-000001, currently Archived' })
    );
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    expect(screen.getByRole('menuitem', { name: 'Open order details' })).toBeOnTheScreen();
    await act(async () => {
      cleanup();
    });

    await renderQuickEdit({ scope: buildScope({ permissions: ['orders.read'] }) });
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
  });

  it.each([
    ['disabled', { disabled: true }],
    ['without a session scope', { scope: null }],
    ['with an incomplete workspace', { scope: buildScope({ workspaceId: '' }) }],
    ['without orders.read', { scope: buildScope({ permissions: ['orders.create'] }) }],
    ['with malformed row identity', { row: buildRow({ id: 'invalid' }) }],
  ])('keeps the trigger disabled and the menu closed when %s', async (_label, props) => {
    const { onIntent } = await renderQuickEdit(props);

    const trigger = screen.getByRole('button', { name: TRIGGER_NAME });
    await fireEvent.press(trigger);

    expect(trigger.props.accessibilityState).toMatchObject({ disabled: true, expanded: false });
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(onIntent).not.toHaveBeenCalled();
  });

  it('dismisses through Close, the backdrop and the trigger without any intent', async () => {
    const { onIntent } = await renderQuickEdit();
    const trigger = () => screen.getByRole('button', { name: TRIGGER_NAME });

    await fireEvent.press(trigger());
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('menuitem')).toBeNull();

    await fireEvent.press(trigger());
    await fireEvent.press(
      screen.getByTestId('bottom-sheet-backdrop', { includeHiddenElements: true })
    );
    expect(screen.queryByRole('menuitem')).toBeNull();

    expect(onIntent).not.toHaveBeenCalled();
  });

  it('shows an anchored menu with no sheet on a tablet or laptop web window and toggles from the trigger', async () => {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    const { onIntent } = await renderQuickEdit();

    for (const width of [TABLET_WIDTH, LAPTOP_WIDTH]) {
      await act(async () => {
        cleanup();
      });
      setWindowWidth(width);
      await renderQuickEdit({ onIntent });

      await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));

      expect(screen.getByTestId('menu-items')).toHaveProp(
        'accessibilityLabel',
        'Order ORD-000001 status'
      );
      expect(screen.queryByTestId('bottom-sheet-surface')).toBeNull();

      await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
      expect(screen.queryByRole('menuitem')).toBeNull();
    }
    expect(onIntent).not.toHaveBeenCalled();
  });

  it('uses the sheet on a phone-width web window', async () => {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    await renderQuickEdit();

    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));

    expect(screen.getByTestId('bottom-sheet-surface')).toBeOnTheScreen();
  });

  it('closes an open menu when the window layout flips between phone and tablet', async () => {
    const { onIntent } = await renderQuickEdit();
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    expect(screen.getByTestId('bottom-sheet-surface')).toBeOnTheScreen();

    await act(async () => setWindowWidth(TABLET_WIDTH));

    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(screen.queryByTestId('bottom-sheet-surface')).toBeNull();
    expect(onIntent).not.toHaveBeenCalled();
  });

  describe('when the scope or row changes while the menu is open', () => {
    it.each([
      ['another user', { scope: buildScope({ userId: 'user-2' }) }],
      ['another workspace', { scope: buildScope({ workspaceId: 'workspace-2' }) }],
      ['a lost session', { scope: null }],
      ['a revoked permission', { scope: buildScope({ permissions: ['orders.read'] }) }],
      ['another order', { row: buildRow({ id: '22222222-2222-4222-8222-222222222222' }) }],
      ['a refreshed row', { row: buildRow({ updatedAt: '2026-12-30T11:00:00.000Z' }) }],
      ['a new status', { row: buildRow({ status: 'confirmed' }) }],
      ['a disabled owner', { disabled: true }],
    ])('closes the menu and reports nothing after %s', async (_label, next) => {
      const { onIntent, rerenderWith } = await renderQuickEdit();
      await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
      expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0);

      await rerenderWith(next);

      expect(screen.queryByRole('menuitem')).toBeNull();
      expect(onIntent).not.toHaveBeenCalled();
    });

    it('does not reopen an earlier menu when the original scope and row come back', async () => {
      const { onIntent, rerenderWith } = await renderQuickEdit();
      await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));

      await rerenderWith({ row: buildRow({ status: 'confirmed' }) });
      await rerenderWith({});

      expect(screen.queryByRole('menuitem')).toBeNull();
      expect(onIntent).not.toHaveBeenCalled();
    });
  });
});
