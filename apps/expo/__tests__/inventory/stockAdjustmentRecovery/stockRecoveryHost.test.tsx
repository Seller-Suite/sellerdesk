import { createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import type { GestureResponderEvent } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  createStockAdjustmentPermissionKey,
  validateStockAdjustmentDraft,
} from '@/inventory/stockAdjustmentDraft';
import {
  createStockRecovery,
  hashStockRecoveryRequest,
  type StockRecoveryContext,
  type StockRecoveryCall,
} from '@/inventory/stockAdjustmentRecovery/stockRecovery';
import { StockRecoveryHost } from '@/inventory/stockAdjustmentRecovery/stockRecoveryHost';
import { createDeviceRecoveryStore, type RecoveryRecord } from '@/operationRecovery/storage';
let mockRetainedSubmit: (() => void) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  const react = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      if (props.label === 'Adjust stock') {
        const onPress = props.onPress;
        mockRetainedSubmit = onPress ? () => onPress({} as GestureResponderEvent) : undefined;
      }
      return react.createElement(actual.Button, props);
    },
  };
});
const { createHash, webcrypto } = jest.requireActual<{
  webcrypto: Crypto;
  createHash: (algorithm: string) => {
    update: (value: string) => { digest: (encoding: string) => string };
  };
}>('node:crypto');

const scope = {
  userId: 'user',
  sessionId: 'session',
  openId: 'open',
  workspaceId: '00000000-0000-4000-8000-000000000001',
  variantId: '00000000-0000-4000-8000-000000000002',
};
const memberId = '00000000-0000-4000-8000-000000000003';
const permissions = ['products.read', 'products.write'];
const permissionKey = createStockAdjustmentPermissionKey(permissions);
const pair = {
  operationId: '00000000-0000-4000-8000-000000000004',
  fingerprint: 'd'.repeat(64),
};

function setup() {
  let record: RecoveryRecord | null = null;
  let generation = 1;
  let dispatchAllowed = true;
  let revision = 0;
  let outcome: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  const ack = (call: StockRecoveryCall) => ({
    ...call.token,
    kind: call.kind,
    workspaceId: call.workspaceId,
    memberId: call.memberId,
    status: outcome,
  });
  const backend = {
    read: jest.fn(async () => record),
    reserveIfEmpty: jest.fn(async (raw: string, current: () => boolean) => {
      if (record || !current()) return false;
      record = { raw, revision: String(++revision) };
      return true;
    }),
    clearIfSame: jest.fn(async (expected: RecoveryRecord, current: () => boolean) => {
      if (expected !== record || !current()) return false;
      record = null;
      return true;
    }),
  };
  const prepare = jest.fn(async (call: StockRecoveryCall) => ack(call));
  const status = jest.fn(async (call: StockRecoveryCall) => ack(call));
  const dispatch = jest.fn(async (_call: StockRecoveryCall) => {
    outcome = 'committed';
    throw new Error('synthetic lost response');
  });
  const hashRequest = jest.fn(async () => 'e'.repeat(64));
  const createOwner = () =>
    createStockRecovery({
      createStore: (read) => createDeviceRecoveryStore(backend, read),
      hashRequest,
      createToken: jest.fn(async () => pair),
    });
  const owner = createOwner();
  const client = createApiClient('http://never.test', {
    fetch: jest.fn(() => {
      throw new Error('legacy transport prohibited');
    }),
  });
  function context(openId = 'open'): StockRecoveryContext {
    const currentGeneration = generation;
    const currentScope = { ...scope, openId };
    return {
      active: true,
      client,
      scope: currentScope,
      permissions,
      memberId,
      capability: { ...currentScope, enabled: true, permissionKey },
      stock: {
        ...currentScope,
        onHand: 10,
        reserved: 3,
        available: 7,
        version: 3,
        variantLabel: 'TEST Blue',
        permissionKey,
      },
      port: { prepare, status, dispatch },
      isCurrent: () => generation === currentGeneration,
      isDispatchCurrent: () => dispatchAllowed && generation === currentGeneration,
      refreshBeforeSubmit: jest.fn(async () => true),
    };
  }
  return {
    owner,
    createOwner,
    context,
    prepare,
    status,
    dispatch,
    backend,
    hashRequest,
    disableDispatch: () => {
      dispatchAllowed = false;
    },
    getRecord: () => record,
    setRecord: (value: RecoveryRecord | null) => {
      record = value;
    },
    setOutcome: (value: typeof outcome) => {
      outcome = value;
    },
    retire: () => {
      generation++;
    },
  };
}
function draft(context: StockRecoveryContext) {
  return validateStockAdjustmentDraft({
    scope: context.scope,
    stock: context.stock,
    permissions,
    text: { quantity: '-2', reason: 'Damaged packing' },
  });
}
const press = (label: string) => fireEvent.press(screen.getByRole('button', { name: label }));
async function typeDraft() {
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-2');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'Damaged packing');
}
async function host(f: ReturnType<typeof setup>, context = f.context(), owner = f.owner) {
  const refresh = jest.fn();
  const onClose = jest.fn();
  const view = await render(
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <StockRecoveryHost
        owner={owner}
        context={context}
        onRefreshStock={refresh}
        onClose={onClose}
      />
    </ThemeModeProvider>
  );
  return { ...view, refresh, onClose };
}

it('hashes the exact normalized server stock.adjust tuple', async () => {
  const input = { quantity: -2, reason: 'Damaged packing' };
  const wanted = createHash('sha256')
    .update(
      JSON.stringify([
        'stock.adjust',
        scope.workspaceId,
        memberId,
        scope.variantId,
        -2,
        'Damaged packing',
      ])
    )
    .digest('hex');
  expect(
    await hashStockRecoveryRequest(
      scope.workspaceId,
      memberId,
      scope.variantId,
      input,
      webcrypto.subtle
    )
  ).toBe(wanted);
});

it('mounted form sends once, stores pair only, then explicitly resolves after lost response without replay', async () => {
  const f = setup();
  const v = await host(f);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeDisabled());
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.dispatch.mock.calls[0]?.[0]).toMatchObject({
    token: pair,
    variantId: scope.variantId,
    input: { quantity: -2, reason: 'Damaged packing' },
  });
  expect(JSON.parse(f.getRecord()!.raw)).toEqual(pair);
  expect(f.status).not.toHaveBeenCalled();
  expect(v.refresh).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry same adjustment' })).toBeNull();
  await press('Check recovery status');
  await waitFor(() => expect(v.refresh).toHaveBeenCalledTimes(1));
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.getRecord()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
});

it('restart reads existing encrypted pair and status only; corrupt slot never opens form', async () => {
  const f = setup();
  const action = f.owner.open(f.context())!;
  expect(await action.submit(draft(f.context()))).toBe('pending');
  action.close();
  const restarted = f.createOwner();
  const c = f.context('new');
  const v = await host(f, c, restarted);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  await press('Check recovery status');
  await waitFor(() => expect(v.refresh).toHaveBeenCalledTimes(1));
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  await v.unmount();
  f.setRecord({ raw: 'corrupt', revision: 'x' });
  const corrupt = await host(f, f.context('corrupt'), f.createOwner());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  await press('Check recovery status');
  expect(f.getRecord()?.raw).toBe('corrupt');
  expect(f.prepare).toHaveBeenCalledTimes(1);
  await corrupt.unmount();
});

it('observed missing token refuses a fresh draft even on a different variant opening', async () => {
  const f = setup();
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  f.setRecord(null);
  a.close();
  const next = f.context('replacement');
  const b = f.owner.open(next)!;
  expect(await b.inspect()).toBe('blocked');
  expect(await b.submit(draft(next))).toBe('blocked');
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('retired root/connection proof during prepare blocks even after a replacement is current', async () => {
  const f = setup();
  let finish!: (value: unknown) => void;
  f.prepare.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }) as never
  );
  const c = f.context();
  const a = f.owner.open(c)!;
  const task = a.submit(draft(c));
  await waitFor(() => expect(f.prepare).toHaveBeenCalledTimes(1));
  f.retire();
  const b = f.owner.open(f.context('new'))!;
  finish({
    ...pair,
    kind: 'stock_adjustment',
    workspaceId: scope.workspaceId,
    memberId,
    status: 'pending',
  });
  expect(await task).toBe('blocked');
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await b.inspect()).toBe('pending');
  expect(f.getRecord()).not.toBeNull();
  expect(await a.resolve()).toBe('inactive');
});

it('mismatched or unknown receipt cannot clear; no new draft dispatch', async () => {
  const f = setup();
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  f.status.mockResolvedValueOnce({ ...pair, status: 'unknown' } as never);
  expect(await a.resolve()).toBe('blocked');
  f.status.mockResolvedValueOnce({
    ...pair,
    kind: 'product_create',
    workspaceId: scope.workspaceId,
    memberId,
    status: 'committed',
  } as never);
  expect(await a.resolve()).toBe('blocked');
  expect(await a.submit(draft(c))).toBe('blocked');
  expect(f.getRecord()).not.toBeNull();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('a reused open id after actor/workspace/variant replacement cannot inherit terminal status', async () => {
  const f = setup();
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  expect(await a.resolve()).toBe('committed');
  expect(await a.inspect()).toBe('committed');
  const replacement = f.context();
  const nextScope = {
    ...replacement.scope,
    userId: 'different-user',
    workspaceId: '00000000-0000-4000-8000-000000000005',
    variantId: '00000000-0000-4000-8000-000000000006',
  };
  const b = f.owner.open({
    ...replacement,
    memberId: '00000000-0000-4000-8000-000000000007',
    scope: nextScope,
  })!;
  expect(await b.inspect()).toBe('clear');
  expect(await a.inspect()).toBe('inactive');
  expect(await a.resolve()).toBe('inactive');
  expect(f.status).toHaveBeenCalledTimes(1);
  const same = f.owner.open(c)!;
  expect(await same.inspect()).toBe('blocked');
  expect(await same.submit(draft(c))).toBe('blocked');
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('does not dispatch when server preflight changes after registration; exact status remains pending', async () => {
  const f = setup();
  const c = {
    ...f.context(),
    refreshBeforeSubmit: jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
  };
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('blocked');
  expect(f.prepare).toHaveBeenCalledTimes(1);
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await a.resolve()).toBe('pending');
  expect(f.getRecord()).not.toBeNull();
});

it('successful acknowledgment cannot clear without a matching terminal status, including contradiction', async () => {
  const f = setup();
  f.dispatch.mockImplementationOnce(
    async (call) =>
      ({
        ...call.token,
        kind: call.kind,
        workspaceId: call.workspaceId,
        memberId: call.memberId,
        ack: 'dispatched',
      }) as never
  );
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  expect(f.getRecord()).not.toBeNull();
  f.setOutcome('definitive_not_committed');
  expect(await a.resolve()).toBe('blocked');
  expect(f.getRecord()).not.toBeNull();
  f.setOutcome('committed');
  expect(await a.resolve()).toBe('committed');
  expect(f.getRecord()).toBeNull();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('status-only recovery remains possible after changed stock, never resubmitting the old draft', async () => {
  const f = setup();
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  a.close();
  const next = f.context('new');
  const fresh = { ...next, stock: { ...next.stock!, version: 4, onHand: 8, available: 5 } };
  const b = f.owner.open(fresh)!;
  expect(await b.resolve()).toBe('committed');
  expect(fresh.refreshBeforeSubmit).not.toHaveBeenCalled();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('a wrong-member acknowledgment is ambiguous, not a verified success; explicit exact status alone resolves it', async () => {
  const f = setup();
  f.dispatch.mockImplementationOnce(
    async (call) =>
      ({
        ...call.token,
        kind: call.kind,
        workspaceId: call.workspaceId,
        memberId: '00000000-0000-4000-8000-000000000007',
        ack: 'dispatched',
      }) as never
  );
  const c = f.context();
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('pending');
  expect(f.status).not.toHaveBeenCalled();
  f.setOutcome('definitive_not_committed');
  expect(await a.resolve()).toBe('definitive_not_committed');
  expect(f.getRecord()).toBeNull();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('copies the original draft context and refuses mutation to the retained caller scope', async () => {
  const f = setup();
  const c = f.context();
  const a = f.owner.open(c)!;
  const before = draft(c);
  const original = c.scope.variantId;
  c.scope.variantId = '00000000-0000-4000-8000-000000000009';
  expect(await a.submit(draft(c))).toBe('invalid');
  expect(await a.submit(before)).toBe('pending');
  expect(f.dispatch.mock.calls[0]?.[0]).toMatchObject({ variantId: original });
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('retained submit from a prior committed draft cannot send after the same opening edits', async () => {
  const f = setup();
  await host(f);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeDisabled());
  await typeDraft();
  const retained = mockRetainedSubmit!;
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-3');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'New reason');
  await act(async () => {
    retained();
  });
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeEnabled();
  await press('Adjust stock');
  await waitFor(() => expect(f.dispatch).toHaveBeenCalledTimes(1));
  expect(f.dispatch.mock.calls[0]?.[0]).toMatchObject({
    input: { quantity: -3, reason: 'New reason' },
  });
});

it('hides terminal recovery text and controls on a stale authority rerender', async () => {
  const f = setup();
  const c = f.context();
  const v = await host(f, c);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeDisabled());
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  await press('Check recovery status');
  await waitFor(() =>
    expect(screen.getByText(/server confirmed a recovered operation/)).toBeOnTheScreen()
  );
  f.retire();
  await v.rerender(
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <StockRecoveryHost
        owner={f.owner}
        context={c}
        onClose={v.onClose}
        onRefreshStock={v.refresh}
      />
    </ThemeModeProvider>
  );
  expect(screen.queryByText(/server confirmed a recovered operation/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check recovery status' })).toBeNull();
});

it('retiring registered admission during held hash stops reservation and prepare', async () => {
  const f = setup();
  let finish!: (hash: string) => void;
  f.hashRequest.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const c = f.context();
  const a = f.owner.open(c)!;
  const task = a.submit(draft(c));
  await waitFor(() => expect(f.hashRequest).toHaveBeenCalledTimes(1));
  f.disableDispatch();
  finish('e'.repeat(64));
  expect(await task).toBe('blocked');
  expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('write-bound storage guard retires during held reservation while resolution remains available', async () => {
  const f = setup();
  let release!: () => void;
  let persistedGuard!: () => boolean;
  f.backend.reserveIfEmpty.mockImplementationOnce(async (raw, current) => {
    persistedGuard = current;
    f.setRecord({ raw, revision: 'held' });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return true;
  });
  const c = f.context();
  const a = f.owner.open(c)!;
  const task = a.submit(draft(c));
  await waitFor(() => expect(f.backend.reserveIfEmpty).toHaveBeenCalledTimes(1));
  f.disableDispatch();
  expect(persistedGuard()).toBe(false);
  release();
  expect(await task).toBe('blocked');
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await a.resolve()).toBe('pending');
  expect(f.status).toHaveBeenCalledTimes(1);
  expect(f.status.mock.calls[0]?.[0].isCurrent()).toBe(true);
  expect(f.getRecord()).not.toBeNull();
});

it('retired admission rejects held prepare credentials and never dispatches; status remains available', async () => {
  const f = setup();
  let release!: () => void;
  let held!: StockRecoveryCall;
  let reachedTransport = false;
  f.prepare.mockImplementationOnce(async (call) => {
    held = call;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (call.isCurrent()) reachedTransport = true;
    return {
      ...call.token,
      kind: call.kind,
      workspaceId: call.workspaceId,
      memberId: call.memberId,
      status: 'pending',
    };
  });
  const c = f.context();
  const a = f.owner.open(c)!;
  const task = a.submit(draft(c));
  await waitFor(() => expect(f.prepare).toHaveBeenCalledTimes(1));
  f.disableDispatch();
  expect(held.isCurrent()).toBe(false);
  release();
  expect(await task).toBe('blocked');
  expect(reachedTransport).toBe(false);
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await a.resolve()).toBe('pending');
  expect(f.status.mock.calls[0]?.[0].isCurrent()).toBe(true);
});

it('retired admission during held registered dispatch prevents transport while exact status remains available', async () => {
  const f = setup();
  let release!: () => void;
  let held!: StockRecoveryCall;
  let reachedTransport = false;
  f.dispatch.mockImplementationOnce(async (call) => {
    held = call;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (call.isCurrent()) reachedTransport = true;
    throw new Error('retired credential');
  });
  const c = f.context();
  const a = f.owner.open(c)!;
  const task = a.submit(draft(c));
  await waitFor(() => expect(f.dispatch).toHaveBeenCalledTimes(1));
  f.disableDispatch();
  expect(held.isCurrent()).toBe(false);
  release();
  expect(await task).toBe('pending');
  expect(reachedTransport).toBe(false);
  expect(await a.resolve()).toBe('pending');
  expect(f.status.mock.calls[0]?.[0].isCurrent()).toBe(true);
});

it('absent dispatch proof fails closed while root-current exact existing terminal receipt can still clear', async () => {
  const f = setup();
  const c = { ...f.context(), isDispatchCurrent: undefined } as unknown as StockRecoveryContext;
  const a = f.owner.open(c)!;
  expect(await a.submit(draft(c))).toBe('blocked');
  expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
  expect(f.prepare).not.toHaveBeenCalled();
  f.setRecord({ raw: JSON.stringify(pair), revision: 'previous' });
  f.setOutcome('committed');
  expect(await a.resolve()).toBe('committed');
  expect(f.status).toHaveBeenCalledTimes(1);
  expect(f.getRecord()).toBeNull();
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('resolution-only mode hides a new stock draft but preserves pending receipt status controls', async () => {
  const f = setup();
  f.disableDispatch();
  const initial = await host(f);
  await waitFor(() =>
    expect(screen.getByText(/Recovery is unresolved or unavailable/)).toBeOnTheScreen()
  );
  expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  await initial.unmount();
  f.setRecord({ raw: JSON.stringify(pair), revision: 'existing' });
  f.setOutcome('committed');
  const pending = await host(f, f.context('resolving'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
  await press('Check recovery status');
  await waitFor(() => expect(pending.refresh).toHaveBeenCalledTimes(1));
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.getRecord()).toBeNull();
});
