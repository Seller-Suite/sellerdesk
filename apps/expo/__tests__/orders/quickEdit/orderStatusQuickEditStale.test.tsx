import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { OrderStatusQuickEdit } from '@/orders/quickEdit/orderStatusQuickEdit';
import type { QuickEditOrderRow, QuickEditScope } from '@/orders/quickEdit/types';

import { buildRow, buildScope, buildWindow } from '../../utils/quickEditFixtures';

type CapturedMenuItem = { key: string; label: string; disabled?: boolean; onPress: () => void };
const mockMenuRenders: { isOpen: boolean; items: CapturedMenuItem[]; onClose: () => void }[] = [];

// Replaces the menu with a recorder so a test can keep a row's callback and call it after a rerender.
jest.mock('@repo/ui', () => ({
  ...jest.requireActual('@repo/ui'),
  Menu: (props: { isOpen: boolean; items: CapturedMenuItem[]; onClose: () => void }) => {
    mockMenuRenders.push({ isOpen: props.isOpen, items: props.items, onClose: props.onClose });
    return null;
  },
}));

const TRIGGER_NAME = 'Change status of order ORD-000001, currently New';

/** The items of the most recent menu render. */
function latestItems(): CapturedMenuItem[] {
  return mockMenuRenders[mockMenuRenders.length - 1]?.items ?? [];
}

/** Renders the quick edit and returns a function that rerenders it with other props. */
async function renderQuickEdit(
  onIntent: jest.Mock,
  scope: QuickEditScope | null = buildScope(),
  row: QuickEditOrderRow = buildRow()
) {
  const element = (
    nextScope: QuickEditScope | null,
    nextRow: QuickEditOrderRow,
    intent = onIntent,
    disabled = false,
    allowStepIntents = true
  ) => (
    <OrderStatusQuickEdit
      allowStepIntents={allowStepIntents}
      disabled={disabled}
      onIntent={intent}
      row={nextRow}
      scope={nextScope}
    />
  );
  const view = await render(element(scope, row));
  return {
    rerenderWith: (
      nextScope: QuickEditScope | null,
      nextRow: QuickEditOrderRow,
      intent: jest.Mock = onIntent,
      disabled = false,
      allowStepIntents = true
    ) => view.rerender(element(nextScope, nextRow, intent, disabled, allowStepIntents)),
    unmount: view.unmount,
  };
}

describe('OrderStatusQuickEdit stale callbacks', () => {
  beforeEach(() => {
    mockMenuRenders.length = 0;
    Dimensions.set(buildWindow(390));
  });

  afterEach(async () => {
    await act(async () => {
      cleanup();
    });
  });

  it('drops a row callback kept from an earlier scope, row or permission', async () => {
    const onIntent = jest.fn();
    const { rerenderWith } = await renderQuickEdit(onIntent);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const kept = latestItems();
    expect(kept.map((item) => item.key)).toEqual(['confirm', 'cancel', 'openDetail']);

    for (const [scope, row] of [
      [buildScope({ userId: 'user-2' }), buildRow()],
      [buildScope({ workspaceId: 'workspace-2' }), buildRow()],
      [buildScope({ permissions: ['orders.read'] }), buildRow()],
      [null, buildRow()],
      [buildScope(), buildRow({ id: '22222222-2222-4222-8222-222222222222' })],
      [buildScope(), buildRow({ status: 'confirmed' })],
      [buildScope(), buildRow({ updatedAt: '2026-12-30T11:00:00.000Z' })],
    ] as const) {
      await rerenderWith(scope, row);
      for (const item of kept) item.onPress();
    }

    expect(onIntent).not.toHaveBeenCalled();
  });

  it('honours a kept callback while the target is still current, through the latest owner callback', async () => {
    const firstOwner = jest.fn();
    const latestOwner = jest.fn();
    const { rerenderWith } = await renderQuickEdit(firstOwner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const kept = latestItems();

    await rerenderWith(buildScope(), buildRow(), latestOwner);
    await act(async () => kept.find((item) => item.key === 'confirm')?.onPress());

    expect(firstOwner).not.toHaveBeenCalled();
    expect(latestOwner).toHaveBeenCalledTimes(1);
    expect(latestOwner).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'applyAction', actionId: 'confirm' })
    );
  });

  it('consumes one intent per opening even if a retained handler is called twice', async () => {
    const owner = jest.fn();
    await renderQuickEdit(owner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const kept = latestItems();
    await act(async () => {
      kept[0]?.onPress();
      kept[0]?.onPress();
      kept[1]?.onPress();
    });
    expect(owner).toHaveBeenCalledTimes(1);
    expect(owner).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'confirm' }));
  });

  it('honours the actual Menu close-before-item stack once, but not a later dismissed callback', async () => {
    const owner = jest.fn();
    await renderQuickEdit(owner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const opened = mockMenuRenders.at(-1);
    await act(async () => {
      opened?.onClose();
      opened?.items[0]?.onPress();
    });
    expect(owner).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const dismissed = mockMenuRenders.at(-1);
    await act(async () => dismissed?.onClose());
    await act(async () => dismissed?.items[0]?.onPress());
    expect(owner).toHaveBeenCalledTimes(1);
  });

  it('rejects old item and close callbacks after dismiss and reopen on the same exact target', async () => {
    const owner = jest.fn();
    await renderQuickEdit(owner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const old = mockMenuRenders.at(-1);
    await act(async () => old?.onClose());
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const fresh = latestItems();
    await act(async () => {
      old?.onClose();
      old?.items[0]?.onPress();
    });
    expect(owner).not.toHaveBeenCalled();
    expect(mockMenuRenders.at(-1)?.isOpen).toBe(true);
    await act(async () => fresh[0]?.onPress());
    expect(owner).toHaveBeenCalledTimes(1);
  });

  it('cannot use older handlers after scope A to B to A, disable and reenable, or unmount', async () => {
    const owner = jest.fn();
    const { rerenderWith, unmount } = await renderQuickEdit(owner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const old = latestItems();
    await rerenderWith(buildScope({ workspaceId: 'workspace-2' }), buildRow());
    await rerenderWith(buildScope(), buildRow());
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const beforeDisable = latestItems();
    await rerenderWith(buildScope(), buildRow(), owner, true);
    await rerenderWith(buildScope(), buildRow(), owner, false);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const beforeUnmount = latestItems();
    await act(async () => {
      old[0]?.onPress();
      beforeDisable[0]?.onPress();
    });
    expect(owner).not.toHaveBeenCalled();
    await unmount();
    await act(async () => beforeUnmount[0]?.onPress());
    expect(owner).not.toHaveBeenCalled();
  });

  it('cannot revive an opted-in prototype action when its capability is removed and restored', async () => {
    const owner = jest.fn();
    const { rerenderWith } = await renderQuickEdit(owner);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const old = latestItems();
    await rerenderWith(buildScope(), buildRow(), owner, false, false);
    await fireEvent.press(
      screen.getByRole('button', { name: 'Order status ORD-000001, currently New' })
    );
    expect(latestItems().map((item) => item.key)).toEqual(['openDetail']);
    await act(async () => old[0]?.onPress());
    await rerenderWith(buildScope(), buildRow(), owner, false, true);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    await act(async () => old[0]?.onPress());
    expect(owner).not.toHaveBeenCalled();
  });

  it('drops a cancel callback after it has been used once and still requires confirmation', async () => {
    const onIntent = jest.fn();
    await renderQuickEdit(onIntent);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const cancel = latestItems().find((item) => item.key === 'cancel');
    await act(async () => cancel?.onPress());
    await act(async () => cancel?.onPress());
    expect(onIntent).toHaveBeenCalledTimes(1);
    expect(onIntent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'requestCancel', confirmation: 'required' })
    );
  });

  it('never revives old handlers when the layout flips phone to tablet and back', async () => {
    const onIntent = jest.fn();
    await renderQuickEdit(onIntent);
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    const old = latestItems();
    await act(async () => Dimensions.set(buildWindow(800)));
    await act(async () => Dimensions.set(buildWindow(390)));
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    await act(async () => old[0]?.onPress());
    expect(onIntent).not.toHaveBeenCalled();
    expect(mockMenuRenders.at(-1)?.isOpen).toBe(true);
  });

  it('closes the menu for the stale-row case: it renders no rows after the row changes', async () => {
    const { rerenderWith } = await renderQuickEdit(jest.fn());
    await fireEvent.press(screen.getByRole('button', { name: TRIGGER_NAME }));
    expect(latestItems()).not.toHaveLength(0);

    await rerenderWith(buildScope(), buildRow({ status: 'confirmed' }));

    expect(mockMenuRenders[mockMenuRenders.length - 1]).toMatchObject({ isOpen: false, items: [] });
  });
});
