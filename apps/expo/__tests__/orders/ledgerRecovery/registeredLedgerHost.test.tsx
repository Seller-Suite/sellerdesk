import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { OperationRecoveryToken, RecordLedgerEntryInput } from '@repo/contracts';

import {
  createRegisteredLedgerController,
  ledgerRequestPreimage,
} from '@/orders/ledgerRecovery/registeredLedgerController';
import {
  createDeviceRecoveryStore,
  type RecoveryRecord,
  type RecoveryReceiptReader,
} from '@/operationRecovery/storage';
import { PaymentCard } from '../../../../../packages/orders/src/components/paymentCard';
import {
  buildOrderDetail,
  buildOrderTarget,
} from '../../../../../packages/orders/__tests__/utils/orderFixtures';

const { webcrypto } = jest.requireActual<{ webcrypto: Crypto }>('node:crypto');
const target = buildOrderTarget();
const MEMBER = '22222222-2222-4222-8222-222222222222';
const ORDER = buildOrderDetail({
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
  let record: RecoveryRecord | null = null;
  let generation = 0;
  let revision = 0;
  let currentKind: 'payment_record' | 'refund_record' = 'payment_record';
  let status: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  let foreign = false;
  let allowed = true;
  let dispatchAllowed = true;
  const receipt = (token: OperationRecoveryToken) => ({
    ...token,
    kind: currentKind,
    workspaceId: target.workspaceId,
    memberId: foreign ? '33333333-3333-4333-8333-333333333333' : MEMBER,
    status,
  });
  const port = {
    prepare: jest.fn(
      async ({ token, kind }: { token: OperationRecoveryToken; kind: typeof currentKind }) => {
        expect(record?.raw).toBe(JSON.stringify(token));
        currentKind = kind;
        status = 'pending';
        return receipt(token);
      }
    ),
    dispatch: jest.fn(
      async (_call: { orderId: string; input: RecordLedgerEntryInput }): Promise<unknown> => {
        throw new Error('Lost response');
      }
    ),
    status: jest.fn(async ({ token }: { token: OperationRecoveryToken }) => receipt(token)),
    fence: jest.fn(async ({ token }: { token: OperationRecoveryToken }) => {
      status = 'definitive_not_committed';
      return receipt(token);
    }),
  };
  // Synthetic stand-in for the required shared root/device guard. The real platform
  // storage and one-shot grant are supplied by the separately reviewed root binding.
  let observed = false;
  const backend: import('@/operationRecovery/storage').RecoveryStorageBackend = {
    read: async () => record,
    reserveIfEmpty: async (raw, current) => {
      if (record || !current()) return false;
      record = { raw, revision: String(++revision) };
      return true;
    },
    clearIfSame: async (previous, current) => {
      if (record !== previous || !current()) return false;
      record = null;
      return true;
    },
  };
  const guardedStore = (
    reader: RecoveryReceiptReader
  ): ReturnType<typeof createDeviceRecoveryStore> => {
    const underlying = createDeviceRecoveryStore(backend, reader);
    return {
      async readPending(opening) {
        const value = await underlying.readPending(opening);
        if (value.status === 'pending') observed = true;
        if (value.status === 'empty' && observed) return { status: 'blocked' };
        return value;
      },
      async reserve(opening, token) {
        if (observed) return { status: 'blocked' };
        const result = await underlying.reserve(opening, token);
        if (result.status === 'reserved') observed = true;
        return result;
      },
      async reconcileAndClear(opening, token) {
        const result = await underlying.reconcileAndClear(opening, token);
        if (result.status === 'resolved') observed = false;
        return result;
      },
    };
  };
  function open() {
    const start = generation;
    return createRegisteredLedgerController({
      opening: {
        userId: target.userId,
        sessionId: 'session',
        workspaceId: target.workspaceId,
        memberId: MEMBER,
        isCurrent: () => start === generation,
      },
      orderId: target.orderId,
      createStore: guardedStore,
      port,
      canResolveKind: () => allowed,
      canDispatchKind: () => allowed && dispatchAllowed,
      crypto: webcrypto,
    });
  }
  return {
    open,
    port,
    slot: () => record,
    eraseObservedPair: () => {
      record = null;
    },
    retire: () => generation++,
    foreign: () => {
      foreign = true;
    },
    stopDispatch: () => {
      dispatchAllowed = false;
    },
    allow: (value: boolean) => {
      allowed = value;
    },
    switchKind: (kind: typeof currentKind) => {
      currentKind = kind;
    },
    verdict: (value: typeof status) => {
      status = value;
    },
    corrupt: () => {
      record = { raw: 'bad', revision: String(++revision) };
    },
  };
}
type Ledger = ReturnType<ReturnType<typeof fixture>['open']>;
async function mount(ledger: Ledger) {
  // Deliberately no API provider: staged forms must not mount the legacy mutation hook.
  return render(
    <PaymentCard
      order={ORDER}
      target={target}
      permissions={target.permissions}
      registeredLedger={ledger}
    />
  );
}
beforeEach(() => mockButtons.clear());

it.each(['payment', 'refund'] as const)(
  'mounts actual PaymentCard, validates amount and locks both forms after lost %s',
  async (kind) => {
    const f = fixture();
    const ledger = f.open();
    await mount(ledger);
    await waitFor(() => expect(ledger.getSnapshot().status).toBe('ready'));
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-amount`), '999999');
    await fireEvent.press(screen.getByTestId(`ledger-${kind}-submit`));
    expect(f.port.prepare).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-amount`), '25.50');
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-reference`), ' TEST-ONLY ');
    const retained = mockButtons.get(kind === 'payment' ? 'Record payment' : 'Record refund')!;
    await fireEvent.press(screen.getByTestId(`ledger-${kind}-submit`));
    await waitFor(() => expect(ledger.getSnapshot().status).toBe('blocked'));
    expect(f.port.dispatch).toHaveBeenCalledTimes(1);
    expect(f.port.dispatch.mock.calls[0]?.[0]).toMatchObject({
      orderId: target.orderId,
      input: { kind, amountMinor: 2550, method: 'upi', reference: 'TEST-ONLY' },
    });
    expect(Object.keys(JSON.parse(f.slot()!.raw)).sort()).toEqual(['fingerprint', 'operationId']);
    expect(f.slot()!.raw).not.toContain('TEST-ONLY');
    await act(async () => {
      retained();
    });
    expect(f.port.dispatch).toHaveBeenCalledTimes(1);
    f.verdict('committed');
    await fireEvent.press(screen.getByText('Check status'));
    await waitFor(() => expect(ledger.getSnapshot().status).toBe('committed'));
    expect(f.slot()).toBeNull();
    expect(f.port.dispatch).toHaveBeenCalledTimes(1);
    expect(f.port.fence).not.toHaveBeenCalled();
  }
);

it('restarts with exact pair, blocks both forms, refuses foreign receipt and never clears or fences it', async () => {
  const f = fixture();
  const original = f.open();
  await original.inspect();
  await original.submit(original.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(f.slot()).not.toBeNull();
  f.retire();
  const fresh = f.open();
  await mount(fresh);
  await waitFor(() => expect(fresh.getSnapshot().status).toBe('blocked'));
  f.foreign();
  await fireEvent.press(screen.getByText('Cancel unresolved attempt if not recorded'));
  await waitFor(() => expect(fresh.getSnapshot().status).toBe('blocked'));
  expect(f.port.fence).not.toHaveBeenCalled();
  expect(f.slot()).not.toBeNull();
  expect(f.port.dispatch).toHaveBeenCalledTimes(1);
});

it('explicit fence uses pending status then independently checks terminal receipt', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  await ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'refund',
    method: 'cash',
    amountMinor: 100,
  });
  await ledger.resolve(ledger.getSnapshot(), true);
  expect(ledger.getSnapshot().status).toBe('discarded');
  expect(f.port.status).toHaveBeenCalledTimes(2);
  expect(f.port.fence).toHaveBeenCalledTimes(1);
  expect(f.slot()).toBeNull();
});

it('does not clear corrupt storage or admit a stale retained submit', async () => {
  const f = fixture();
  f.corrupt();
  const ledger = f.open();
  await mount(ledger);
  await waitFor(() => expect(ledger.getSnapshot().status).toBe('blocked'));
  await fireEvent.press(screen.getByText('Check status'));
  await waitFor(() => expect(ledger.getSnapshot().status).toBe('blocked'));
  expect(f.slot()?.raw).toBe('bad');
  expect(f.port.status).not.toHaveBeenCalled();
  expect(f.port.prepare).not.toHaveBeenCalled();
});

it('retires exact opening before prepare resolves; never dispatches a body to a successor', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prepare = f.port.prepare.getMockImplementation()!;
  f.port.prepare.mockImplementationOnce(async (call) => {
    const response = await prepare(call);
    await held;
    return response;
  });
  const operation = ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  await waitFor(() => expect(f.port.prepare).toHaveBeenCalledTimes(1));
  f.retire();
  release();
  await operation;
  expect(f.port.dispatch).not.toHaveBeenCalled();
  expect(f.slot()).not.toBeNull();
});

it('canonicalizes workspace/member/order case, kind and absent reference exactly', () => {
  expect(
    ledgerRequestPreimage(
      target.workspaceId.toUpperCase(),
      MEMBER.toUpperCase(),
      target.orderId.toUpperCase(),
      {
        kind: 'refund',
        method: 'cash',
        amountMinor: 100,
      }
    )
  ).toBe(
    JSON.stringify([
      target.workspaceId,
      MEMBER,
      target.orderId,
      JSON.stringify(['refund', 100, 'cash', null]),
    ])
  );
});

it('retains the exact encrypted pair and refuses fence after an observed ACK contradicts terminal status', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  f.port.dispatch.mockImplementationOnce(async () => {
    const token = JSON.parse(f.slot()!.raw) as OperationRecoveryToken;
    f.verdict('definitive_not_committed');
    return {
      ...token,
      kind: 'payment_record',
      workspaceId: target.workspaceId,
      memberId: MEMBER,
      ack: 'dispatched',
    };
  });
  await ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(ledger.getSnapshot().status).toBe('blocked');
  expect(f.slot()).not.toBeNull();
  await ledger.resolve(ledger.getSnapshot(), true);
  expect(ledger.getSnapshot().status).toBe('blocked');
  expect(f.port.fence).not.toHaveBeenCalled();
  expect(f.slot()).not.toBeNull();
  f.verdict('pending');
  await ledger.resolve(ledger.getSnapshot(), true);
  expect(f.port.fence).not.toHaveBeenCalled();
  expect(f.slot()).not.toBeNull();
  f.verdict('committed');
  await ledger.resolve(ledger.getSnapshot());
  expect(ledger.getSnapshot().status).toBe('committed');
  expect(f.slot()).toBeNull();
});

it('explicit unavailable staged controller mounts neither legacy form nor legacy mutation', async () => {
  await render(
    <PaymentCard
      order={ORDER}
      target={target}
      permissions={target.permissions}
      registeredLedger={null}
    />
  );
  expect(screen.getByText('Payment recovery is unavailable in this opening.')).toBeOnTheScreen();
  expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
  expect(screen.queryByTestId('ledger-refund-submit')).toBeNull();
});

it('replacing the injected opening clears private drafts and refuses retained form actions', async () => {
  const f = fixture();
  const first = f.open();
  const result = await mount(first);
  await waitFor(() => expect(first.getSnapshot().status).toBe('ready'));
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '50');
  await fireEvent.changeText(screen.getByTestId('ledger-payment-reference'), 'PRIVATE-TEST');
  const retained = mockButtons.get('Record payment')!;
  f.retire();
  const second = f.open();
  await result.rerender(
    <PaymentCard
      order={ORDER}
      target={target}
      permissions={target.permissions}
      registeredLedger={second}
    />
  );
  await waitFor(() => expect(second.getSnapshot().status).toBe('ready'));
  expect(screen.getByTestId('ledger-payment-amount').props.value).toBe('');
  expect(screen.getByTestId('ledger-payment-reference').props.value).toBe('');
  await act(async () => {
    retained();
  });
  expect(f.port.prepare).not.toHaveBeenCalled();
});

it('refuses mismatched selected actor even with a live injected controller and never mounts legacy', async () => {
  const f = fixture();
  const ledger = f.open();
  await render(
    <PaymentCard
      order={ORDER}
      target={{ ...target, userId: '33333333-3333-4333-8333-333333333333' }}
      permissions={target.permissions}
      registeredLedger={ledger}
    />
  );
  expect(screen.getByText('Payment recovery is unavailable in this opening.')).toBeOnTheScreen();
  expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
  expect(ledger.getSnapshot().status).toBe('checking');
});

it('an exact acknowledgment clears only after independent committed status', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  f.port.dispatch.mockImplementationOnce(async () => {
    const token = JSON.parse(f.slot()!.raw) as OperationRecoveryToken;
    f.verdict('committed');
    return {
      ...token,
      kind: 'payment_record',
      workspaceId: target.workspaceId,
      memberId: MEMBER,
      ack: 'dispatched',
    };
  });
  await ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(f.port.status).toHaveBeenCalledTimes(1);
  expect(ledger.getSnapshot().status).toBe('committed');
  expect(f.slot()).toBeNull();
});

it('current kind capability retirement while status resolves retains the exact slot', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  await ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  f.verdict('committed');
  const status = f.port.status.getMockImplementation()!;
  f.port.status.mockImplementationOnce(async (call) => {
    const answer = await status(call);
    f.allow(false);
    return answer;
  });
  await ledger.resolve(ledger.getSnapshot());
  expect(f.slot()).not.toBeNull();
  expect(ledger.getSnapshot().status).toBe('blocked');
});

it('stopping new registered dispatch still permits exact existing resolution', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  await ledger.submit(ledger.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  f.stopDispatch();
  expect(ledger.canSubmit('payment')).toBe(false);
  expect(ledger.canSubmit('refund')).toBe(false);
  f.verdict('committed');
  await ledger.resolve(ledger.getSnapshot());
  expect(ledger.getSnapshot().status).toBe('committed');
  expect(f.slot()).toBeNull();
  expect(f.port.dispatch).toHaveBeenCalledTimes(1);
});

it('retiring a still-mounted opening synchronously removes private draft fields and retained actions', async () => {
  const f = fixture();
  const ledger = f.open();
  await mount(ledger);
  await waitFor(() => expect(ledger.getSnapshot().status).toBe('ready'));
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '100');
  await fireEvent.changeText(screen.getByTestId('ledger-payment-reference'), 'PRIVATE-REF');
  const submit = mockButtons.get('Record payment')!;
  await act(async () => {
    ledger.retire();
  });
  expect(screen.queryByTestId('ledger-payment-amount')).toBeNull();
  expect(screen.queryByTestId('ledger-payment-reference')).toBeNull();
  expect(screen.queryByTestId('ledger-refund-reference')).toBeNull();
  expect(screen.getByText('Payment recovery is unavailable in this opening.')).toBeOnTheScreen();
  await act(async () => {
    submit();
  });
  expect(f.port.prepare).not.toHaveBeenCalled();
});

it('an observed pair that disappears is not empty-authority proof; no status guess, fence or resubmit', async () => {
  const f = fixture();
  const ledger = f.open();
  await ledger.inspect();
  const input = { kind: 'payment', method: 'upi', amountMinor: 200 } as const;
  await ledger.submit(ledger.getSnapshot(), target.orderId, input);
  expect(f.slot()).not.toBeNull();
  f.eraseObservedPair();
  await ledger.resolve(ledger.getSnapshot());
  await ledger.resolve(ledger.getSnapshot(), true);
  await ledger.submit(ledger.getSnapshot(), target.orderId, input);
  expect(ledger.getSnapshot().status).toBe('blocked');
  expect(f.port.prepare).toHaveBeenCalledTimes(1);
  expect(f.port.dispatch).toHaveBeenCalledTimes(1);
  expect(f.port.status).not.toHaveBeenCalled();
  expect(f.port.fence).not.toHaveBeenCalled();
});

it('pins the server-attested ledger kind on a restored pair and refuses contradictory kind', async () => {
  const f = fixture();
  const original = f.open();
  await original.inspect();
  await original.submit(original.getSnapshot(), target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  f.retire();
  const fresh = f.open();
  await fresh.inspect();
  await fresh.resolve(fresh.getSnapshot());
  expect(fresh.getSnapshot().status).toBe('blocked');
  f.switchKind('refund_record');
  f.verdict('committed');
  await fresh.resolve(fresh.getSnapshot());
  expect(fresh.getSnapshot().status).toBe('blocked');
  expect(f.slot()).not.toBeNull();
});

it('the required shared guard blocks a successor opening after the known pair disappears', async () => {
  const f = fixture();
  const first = f.open();
  await first.inspect();
  const input = { kind: 'payment', method: 'upi', amountMinor: 200 } as const;
  await first.submit(first.getSnapshot(), target.orderId, input);
  expect(f.slot()).not.toBeNull();
  f.retire();
  f.eraseObservedPair();
  const second = f.open();
  await second.inspect();
  expect(second.getSnapshot().status).toBe('blocked');
  await second.resolve(second.getSnapshot(), true);
  await second.submit(second.getSnapshot(), target.orderId, input);
  expect(f.port.prepare).toHaveBeenCalledTimes(1);
  expect(f.port.dispatch).toHaveBeenCalledTimes(1);
  expect(f.port.fence).not.toHaveBeenCalled();
});
