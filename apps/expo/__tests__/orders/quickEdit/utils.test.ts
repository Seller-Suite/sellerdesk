import {
  buildQuickEditTarget,
  hasKnownOrderStates,
  hasQuickEditScope,
  hasQuickEditRowIdentity,
  isQuickEditTargetCurrent,
  resolveQuickEditIntent,
  selectQuickEditActions,
} from '@/orders/quickEdit/utils';

import { buildRow, buildScope } from '../../utils/quickEditFixtures';

/** Reads the step ids a selection offers, or an empty list when it only offers open-detail. */
function offeredIds(selection: ReturnType<typeof selectQuickEditActions>) {
  return selection.kind === 'actions' ? selection.actions.map((action) => action.id) : [];
}

describe('selectQuickEditActions', () => {
  it.each([
    ['new', 'unfulfilled', ['confirm', 'cancel']],
    ['confirmed', 'unfulfilled', ['process', 'cancel']],
    ['confirmed', 'packed', ['process']],
    ['processing', 'unfulfilled', ['cancel']],
  ] as const)(
    'offers the contract-allowed steps for %s and %s',
    (status, fulfilmentStatus, ids) => {
      const selection = selectQuickEditActions(
        buildScope(),
        buildRow({ status, fulfilmentStatus })
      );

      expect(offeredIds(selection)).toEqual(ids);
    }
  );

  it.each([
    ['processing', 'packed'],
    ['processing', 'shipped'],
    ['shipped', 'shipped'],
    ['delivered', 'delivered'],
    ['cancelled', 'unfulfilled'],
    ['returned', 'delivered'],
  ] as const)('offers no step for %s and %s', (status, fulfilmentStatus) => {
    const selection = selectQuickEditActions(buildScope(), buildRow({ status, fulfilmentStatus }));

    expect(selection).toEqual({ kind: 'detailOnly', reason: 'noActions' });
  });

  it('labels each step as the order detail does and marks only cancel destructive', () => {
    const selection = selectQuickEditActions(buildScope(), buildRow({ status: 'confirmed' }));

    expect(selection).toEqual({
      kind: 'actions',
      actions: [
        { id: 'process', label: 'Start processing', destructive: false },
        { id: 'cancel', label: 'Cancel order', destructive: true },
      ],
    });
  });

  it('fails closed to open-detail without the orders.create permission', () => {
    const scope = buildScope({ permissions: ['orders.read', 'orders.recordPayment'] });

    expect(selectQuickEditActions(scope, buildRow())).toEqual({
      kind: 'detailOnly',
      reason: 'noPermission',
    });
  });

  it('does not offer a step for a caller lacking read access even with create permission', () => {
    expect(
      selectQuickEditActions(buildScope({ permissions: ['orders.create'] }), buildRow())
    ).toEqual({
      kind: 'detailOnly',
      reason: 'noPermission',
    });
  });

  it.each([{ id: 'not-a-real-order-id' }, { updatedAt: '' }, { orderNumber: '' }])(
    'fails closed for an invalid list identity %p',
    (override) => {
      const row = buildRow(override);
      const scope = buildScope();
      expect(hasQuickEditRowIdentity(row)).toBe(false);
      expect(selectQuickEditActions(scope, row)).toEqual({
        kind: 'detailOnly',
        reason: 'invalidRow',
      });
      expect(
        resolveQuickEditIntent({ kind: 'detail' }, buildQuickEditTarget(scope, row), scope, row)
      ).toBeNull();
    }
  );

  it.each([
    { status: 'archived' },
    { fulfilmentStatus: 'lost' },
    { returnStatus: 'escalated' },
    { status: undefined },
  ])('fails closed to open-detail for an unknown state %p', (override) => {
    const row = { ...buildRow(), ...override } as unknown as ReturnType<typeof buildRow>;

    expect(selectQuickEditActions(buildScope(), row)).toEqual({
      kind: 'detailOnly',
      reason: 'unknownState',
    });
    expect(hasKnownOrderStates(row)).toBe(false);
  });
});

describe('hasQuickEditScope', () => {
  it.each([
    [null, false],
    [undefined, false],
    [buildScope({ userId: '' }), false],
    [buildScope({ userId: '   ' }), false],
    [buildScope({ workspaceId: '' }), false],
    [buildScope({ permissions: ['orders.create'] }), false],
    [buildScope(), true],
  ])('reports %p as %p', (scope, expected) => {
    expect(hasQuickEditScope(scope)).toBe(expected);
  });
});

describe('isQuickEditTargetCurrent', () => {
  const scope = buildScope();
  const row = buildRow();
  const target = buildQuickEditTarget(scope, row);

  it('is true for the scope and row the target was built from', () => {
    expect(isQuickEditTargetCurrent(target, scope, row)).toBe(true);
  });

  it.each([
    ['another user', buildScope({ userId: 'user-2' }), row],
    ['another workspace', buildScope({ workspaceId: 'workspace-2' }), row],
    ['no scope', null, row],
    ['a changed permission', buildScope({ permissions: ['orders.read'] }), row],
    ['another order', scope, buildRow({ id: '22222222-2222-4222-8222-222222222222' })],
    ['a new status', scope, buildRow({ status: 'confirmed' })],
    ['a new fulfilment status', scope, buildRow({ fulfilmentStatus: 'packed' })],
    ['a new return status', scope, buildRow({ returnStatus: 'requested' })],
    ['a newer update', scope, buildRow({ updatedAt: '2026-12-30T10:00:01.000Z' })],
  ])('is false for %s', (_label, liveScope, liveRow) => {
    expect(isQuickEditTargetCurrent(target, liveScope, liveRow)).toBe(false);
  });
});

describe('resolveQuickEditIntent', () => {
  const scope = buildScope();

  it('turns confirm and process into plain apply intents carrying the target', () => {
    const newRow = buildRow();
    const confirmed = buildRow({ status: 'confirmed' });

    expect(
      resolveQuickEditIntent(
        { kind: 'action', actionId: 'confirm' },
        buildQuickEditTarget(scope, newRow),
        scope,
        newRow
      )
    ).toEqual({
      kind: 'applyAction',
      actionId: 'confirm',
      target: buildQuickEditTarget(scope, newRow),
    });
    expect(
      resolveQuickEditIntent(
        { kind: 'action', actionId: 'process' },
        buildQuickEditTarget(scope, confirmed),
        scope,
        confirmed
      )
    ).toMatchObject({ kind: 'applyAction', actionId: 'process' });
  });

  it('turns cancel into a request that always requires confirmation', () => {
    const row = buildRow();
    const intent = resolveQuickEditIntent(
      { kind: 'action', actionId: 'cancel' },
      buildQuickEditTarget(scope, row),
      scope,
      row
    );

    expect(intent).toMatchObject({
      kind: 'requestCancel',
      actionId: 'cancel',
      confirmation: 'required',
    });
  });

  it('turns open-detail into an intent with the target and nothing else', () => {
    const row = buildRow({ status: 'shipped', fulfilmentStatus: 'shipped' });
    const target = buildQuickEditTarget(scope, row);

    expect(resolveQuickEditIntent({ kind: 'detail' }, target, scope, row)).toEqual({
      kind: 'openDetail',
      target,
    });
  });

  it('drops a step the live states no longer allow', () => {
    const row = buildRow();
    const target = buildQuickEditTarget(scope, row);

    expect(
      resolveQuickEditIntent({ kind: 'action', actionId: 'process' }, target, scope, row)
    ).toBeNull();
  });

  it('drops a step and open-detail once the permission, scope or row moved on', () => {
    const row = buildRow();
    const target = buildQuickEditTarget(scope, row);
    const confirm = { kind: 'action', actionId: 'confirm' } as const;
    const readOnly = buildScope({ permissions: ['orders.read'] });

    expect(resolveQuickEditIntent(confirm, target, readOnly, row)).toBeNull();
    expect(resolveQuickEditIntent(confirm, target, null, row)).toBeNull();
    expect(resolveQuickEditIntent({ kind: 'detail' }, target, null, row)).toBeNull();
    expect(
      resolveQuickEditIntent(confirm, target, buildScope({ workspaceId: 'workspace-2' }), row)
    ).toBeNull();
    expect(
      resolveQuickEditIntent(
        { kind: 'detail' },
        target,
        scope,
        buildRow({ id: '22222222-2222-4222-8222-222222222222' })
      )
    ).toBeNull();
    expect(
      resolveQuickEditIntent(confirm, target, scope, buildRow({ status: 'confirmed' }))
    ).toBeNull();
  });
});
