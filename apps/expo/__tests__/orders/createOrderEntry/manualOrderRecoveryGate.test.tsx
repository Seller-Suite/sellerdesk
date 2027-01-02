import { act, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, useLayoutEffect } from 'react';
import { Text } from 'react-native';

import { ManualOrderRecoveryGate } from '@/orders/createOrderEntry/manualOrderRecoveryGate';
import type { createRegisteredOrderDispatch } from '@/orders/createOrderEntry/registeredOrderDispatch';

type Dispatch = ReturnType<typeof createRegisteredOrderDispatch>;
type Answer = Awaited<ReturnType<Dispatch['resolve']>>;

const mockPresses = new Map<string, () => void>();

jest.mock('@repo/ui', () => {
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Box: Native.View,
    Text: Native.Text,
    Button: ({ label, onPress }: { label: string; onPress: () => void }) => {
      mockPresses.set(label, onPress);
      return <Native.Text testID={label}>{label}</Native.Text>;
    },
  };
});

function fixture(initial: Answer = { status: 'pending' }) {
  let current = true;
  const resolve = jest.fn<Promise<Answer>, Parameters<Dispatch['resolve']>>();
  const inspect = jest.fn<Promise<Answer>, []>().mockResolvedValue(initial);
  const retireDispatch = jest.fn(() => {
    current = false;
  });
  const dispatch: Dispatch = {
    isCurrent: () => current,
    retire: retireDispatch,
    inspect,
    resolve,
    submit: async () => ({ status: 'blocked' }),
    matchesScope: () => current,
  };
  return {
    dispatch,
    resolve,
    inspect,
    retireDispatch,
    retire: () => {
      current = false;
    },
  };
}

it('a terminal committed response shows refresh only; old pending controls cannot fence', async () => {
  const f = fixture();
  const refresh = jest.fn();
  f.resolve.mockResolvedValueOnce({ status: 'committed' });
  await render(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={refresh}>
      <Text>Editor</Text>
    </ManualOrderRecoveryGate>
  );
  await screen.findByTestId('Check status');
  const check = mockPresses.get('Check status')!;
  const oldFence = mockPresses.get('Cancel unresolved attempt if not committed')!;
  await act(async () => {
    check();
  });
  expect(await screen.findByTestId('Refresh Orders')).toBeTruthy();
  expect(screen.queryByText('Editor')).toBeNull();
  expect(screen.queryByText('View order')).toBeNull();
  await act(async () => {
    oldFence();
  });
  expect(f.resolve).toHaveBeenCalledTimes(1);
  const press = mockPresses.get('Refresh Orders')!;
  await act(async () => {
    press();
    press();
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('retained refresh cannot navigate after a successor or same-batch retirement', async () => {
  const f = fixture();
  const next = fixture();
  const refresh = jest.fn();
  f.resolve.mockResolvedValueOnce({ status: 'committed' });
  const view = await render(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={refresh}>
      <Text>Editor</Text>
    </ManualOrderRecoveryGate>
  );
  await act(async () => {
    await screen.findByTestId('Check status');
    mockPresses.get('Check status')!();
  });
  await screen.findByTestId('Refresh Orders');
  const staleRefresh = mockPresses.get('Refresh Orders')!;
  f.retire();
  await act(async () => {
    staleRefresh();
  });
  expect(refresh).not.toHaveBeenCalled();
  await view.rerender(
    <ManualOrderRecoveryGate dispatch={next.dispatch} onRefreshOrders={refresh}>
      <Text>Next editor</Text>
    </ManualOrderRecoveryGate>
  );
  await waitFor(() => expect(screen.getByTestId('Check status')).toBeTruthy());
  await act(async () => {
    staleRefresh();
  });
  expect(refresh).not.toHaveBeenCalled();
});

it('a single in-flight check suppresses retained duplicate checks and fences', async () => {
  const f = fixture();
  let finish!: (answer: Answer) => void;
  f.resolve.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={jest.fn()}>
      <Text>Editor</Text>
    </ManualOrderRecoveryGate>
  );
  await screen.findByTestId('Check status');
  const oldCheck = mockPresses.get('Check status')!;
  const oldFence = mockPresses.get('Cancel unresolved attempt if not committed')!;
  await act(async () => {
    oldCheck();
    oldCheck();
    oldFence();
  });
  expect(f.resolve).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish({ status: 'definitive_not_committed' });
  });
  expect(await screen.findByText('Editor')).toBeTruthy();
  await act(async () => {
    oldFence();
  });
  expect(f.resolve).toHaveBeenCalledTimes(1);
});

it('joins the in-flight inspection across actual StrictMode effect replay and retires on real unmount', async () => {
  const f = fixture();
  let finish!: (answer: Answer) => void;
  f.inspect.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const setup = jest.fn();
  const cleanup = jest.fn();
  function Probe() {
    useLayoutEffect(() => {
      setup();
      return () => {
        cleanup();
      };
    }, []);
    return null;
  }
  const view = await render(
    <StrictMode>
      <Probe />
      <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={jest.fn()}>
        <Text>Editor</Text>
      </ManualOrderRecoveryGate>
    </StrictMode>
  );
  // Ensure this actually exercised React's layout-effect replay rather than only the normal mount.
  expect(setup).toHaveBeenCalledTimes(2);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(f.inspect).toHaveBeenCalledTimes(1);
  expect(f.retireDispatch).not.toHaveBeenCalled();
  await act(async () => {
    finish({ status: 'pending' });
  });
  expect(await screen.findByTestId('Check status')).toBeTruthy();
  expect(f.dispatch.isCurrent()).toBe(true);
  const oldCheck = mockPresses.get('Check status')!;
  await view.unmount();
  await act(async () => {
    oldCheck();
  });
  expect(f.retireDispatch).toHaveBeenCalledTimes(1);
  expect(f.resolve).not.toHaveBeenCalled();
});

it('rotates the response claim even when the same pending answer object is returned', async () => {
  const pending: Answer = { status: 'pending' };
  const f = fixture(pending);
  f.resolve.mockResolvedValueOnce(pending).mockResolvedValueOnce({ status: 'committed' });
  await render(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={jest.fn()}>
      <Text>Editor</Text>
    </ManualOrderRecoveryGate>
  );
  await screen.findByTestId('Check status');
  const firstCheck = mockPresses.get('Check status')!;
  const firstFence = mockPresses.get('Cancel unresolved attempt if not committed')!;
  await act(async () => {
    firstCheck();
  });
  const freshCheck = mockPresses.get('Check status')!;
  expect(freshCheck).not.toBe(firstCheck);
  await act(async () => {
    firstCheck();
    firstFence();
  });
  expect(f.resolve).toHaveBeenCalledTimes(1);
  await act(async () => {
    freshCheck();
  });
  expect(await screen.findByTestId('Refresh Orders')).toBeTruthy();
  expect(f.resolve).toHaveBeenCalledTimes(2);
});

it('retires a replaced owner and cannot revive it through a same-component owner ABA', async () => {
  const f = fixture();
  const next = fixture();
  const view = await render(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={jest.fn()}>
      <Text>Editor</Text>
    </ManualOrderRecoveryGate>
  );
  await screen.findByTestId('Check status');
  const oldFence = mockPresses.get('Cancel unresolved attempt if not committed')!;
  await view.rerender(
    <ManualOrderRecoveryGate dispatch={next.dispatch} onRefreshOrders={jest.fn()}>
      <Text>Next editor</Text>
    </ManualOrderRecoveryGate>
  );
  expect(f.retireDispatch).toHaveBeenCalledTimes(1);
  await screen.findByTestId('Check status');
  await view.rerender(
    <ManualOrderRecoveryGate dispatch={f.dispatch} onRefreshOrders={jest.fn()}>
      <Text>Old editor</Text>
    </ManualOrderRecoveryGate>
  );
  await act(async () => {
    oldFence();
  });
  expect(f.resolve).not.toHaveBeenCalled();
  expect(next.retireDispatch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Old editor')).toBeNull();
  expect(screen.queryByTestId('Check status')).toBeNull();
});
