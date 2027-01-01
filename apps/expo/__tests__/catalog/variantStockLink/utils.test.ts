import { createApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

import type { Variant } from '@/catalog/catalogRows';
import type { VariantStockGateInput } from '@/catalog/variantStockLink/types';
import {
  catalogReadScope,
  describeVariantStockTarget,
  isCatalogReadSettled,
  isLoadedVariant,
  resolveVariantStockGate,
  toVariantStockTarget,
} from '@/catalog/variantStockLink/utils';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const READ: Permission[] = ['products.read'];
const MEMBER = '88888888-8888-4888-8888-888888888888';
const CLIENT = createApiClient('http://api.test');

const variant: Variant = {
  id: VARIANT,
  productId: PRODUCT,
  productName: 'TEST-ONLY shirt',
  label: 'TEST-ONLY Blue',
  sku: 'TEST-SKU',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};

/** A coherent, ready input that each case then breaks in one way. */
function input(overrides: Partial<VariantStockGateInput> = {}): VariantStockGateInput {
  const session = {
    isPending: false,
    data: {
      user: { id: 'TEST-ONLY user' },
      session: { id: 'TEST-ONLY s', userId: 'TEST-ONLY user' },
    },
  };
  const permissions = overrides.selectedWorkspace?.permissions ?? READ;
  const clientId = overrides.clientId ?? 1;
  const client = overrides.client ?? CLIENT;
  return {
    enabled: true,
    session,
    selectedWorkspace: { id: WORKSPACE, permissions: READ },
    isSelectionReady: true,
    workspaceId: WORKSPACE,
    catalogScope: catalogReadScope(
      'TEST-ONLY s',
      'TEST-ONLY user',
      WORKSPACE,
      permissions,
      clientId
    ),
    client,
    clientId,
    authorization: {
      client,
      userId: 'TEST-ONLY user',
      sessionId: 'TEST-ONLY s',
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      permissions,
      isCurrent: () => true,
    },
    connection: { ready: true, isCurrent: () => true },
    ...overrides,
  };
}

describe('resolveVariantStockGate', () => {
  it('opens for a settled coherent session in the catalog workspace with products.read', () => {
    const gate = resolveVariantStockGate(input());
    expect(gate).toMatchObject({ workspaceId: WORKSPACE, permissions: READ });
    expect(JSON.parse(gate!.scopeKey)).toEqual([
      'variant-stock-link',
      input().catalogScope,
      1,
      'TEST-ONLY user',
      'TEST-ONLY s',
      WORKSPACE,
      MEMBER,
      READ,
      null,
      null,
    ]);
  });

  it('retires the key on a new root/selection or browser connection generation', () => {
    const original = input();
    const scoped = (opening: string, generation: number) =>
      resolveVariantStockGate({
        ...original,
        authorization: { ...original.authorization!, opening },
        connection: { ...original.connection!, generation },
      })!.scopeKey;
    expect(scoped('first', 1)).not.toBe(scoped('next', 1));
    expect(scoped('first', 1)).not.toBe(scoped('first', 2));
    expect(scoped('first', 1)).toBe(scoped('first', 1));
  });

  it('binds the scope key to the current client id', () => {
    const first = resolveVariantStockGate(input({ clientId: 1 }))!.scopeKey;
    expect(resolveVariantStockGate(input({ clientId: 2 }))!.scopeKey).not.toBe(first);
    expect(resolveVariantStockGate(input({ clientId: 1 }))!.scopeKey).toBe(first);
  });

  it('binds the scope key to the catalog scope, session, user, workspace and sorted permissions', () => {
    const base = resolveVariantStockGate(input())!.scopeKey;
    expect(resolveVariantStockGate(input({ catalogScope: 'scope-2' }))).toBeNull();
    const reordered = resolveVariantStockGate(
      input({ selectedWorkspace: { id: WORKSPACE, permissions: ['products.read', 'orders.read'] } })
    )!.scopeKey;
    const swapped = resolveVariantStockGate(
      input({ selectedWorkspace: { id: WORKSPACE, permissions: ['orders.read', 'products.read'] } })
    )!.scopeKey;
    expect(reordered).toBe(swapped);
    expect(reordered).not.toBe(base);
  });

  it.each([
    ['the disabled route', { enabled: false }],
    ['unknown connection', { connection: null }],
    ['offline connection', { connection: { ready: false, isCurrent: () => false } }],
    ['a stale connection proof', { connection: { ready: true, isCurrent: () => false } }],
    ['no member proof', { authorization: null }],
    [
      'a retired member proof',
      { authorization: { ...input().authorization!, isCurrent: (): boolean => false } },
    ],
    [
      'another actor member proof',
      { authorization: { ...input().authorization!, userId: 'other' } },
    ],
    [
      'another session member proof',
      { authorization: { ...input().authorization!, sessionId: 'other' } },
    ],
    [
      'another workspace member proof',
      { authorization: { ...input().authorization!, workspaceId: 'other' } },
    ],
    [
      'another client member proof',
      {
        authorization: { ...input().authorization!, client: createApiClient('http://other.test') },
      },
    ],
    ['stale grants', { authorization: { ...input().authorization!, permissions: [] } }],
    ['a pending session', { session: { isPending: true, data: input().session.data } }],
    [
      'a refreshing session',
      { session: { isPending: false, isRefetching: true, data: input().session.data } },
    ],
    [
      'a session error',
      { session: { isPending: false, error: new Error('x'), data: input().session.data } },
    ],
    ['no session', { session: { isPending: false, data: undefined } }],
    [
      'a session that belongs to another user',
      {
        session: {
          isPending: false,
          data: { user: { id: 'a' }, session: { id: 's', userId: 'b' } },
        },
      },
    ],
    ['a selection that is not ready', { isSelectionReady: false }],
    ['no selected workspace', { selectedWorkspace: undefined }],
    [
      'a different selected workspace',
      { selectedWorkspace: { id: 'other-workspace', permissions: READ } },
    ],
    [
      'no products.read',
      { selectedWorkspace: { id: WORKSPACE, permissions: ['orders.read'] as Permission[] } },
    ],
  ] as const)('stays closed for %s', (_name, overrides) => {
    expect(resolveVariantStockGate(input(overrides))).toBeNull();
  });
});

describe('variant targets', () => {
  it('keeps only the loaded row identity and names', () => {
    expect(toVariantStockTarget(variant)).toEqual({
      id: VARIANT,
      productId: PRODUCT,
      productName: 'TEST-ONLY shirt',
      label: 'TEST-ONLY Blue',
    });
  });

  it('names the exact variant and falls back for an unlabeled one', () => {
    expect(describeVariantStockTarget(toVariantStockTarget(variant))).toBe(
      'TEST-ONLY shirt, TEST-ONLY Blue'
    );
    expect(describeVariantStockTarget(toVariantStockTarget({ ...variant, label: '' }))).toBe(
      'TEST-ONLY shirt, Default variant'
    );
  });

  it('treats only the identical loaded row object as current', () => {
    const loaded = new Map([[variant.id, variant]]);
    expect(isLoadedVariant(loaded, variant)).toBe(true);
    expect(isLoadedVariant(loaded, { ...variant })).toBe(false);
    expect(isLoadedVariant(new Map(), variant)).toBe(false);
  });
});

describe('isCatalogReadSettled', () => {
  const settled = input().session;

  it('is true only for a settled coherent session with a ready selection', () => {
    expect(isCatalogReadSettled(settled, true)).toBe(true);
    expect(isCatalogReadSettled(settled, false)).toBe(false);
  });

  it.each([
    ['pending', { ...settled, isPending: true }],
    ['refetching', { ...settled, isRefetching: true }],
    ['errored', { ...settled, error: new Error('x') }],
    ['missing', { isPending: false, data: undefined }],
    ['without a session id', { isPending: false, data: { user: { id: 'u' }, session: null } }],
    [
      'owned by another user',
      { isPending: false, data: { user: { id: 'u' }, session: { id: 's', userId: 'other' } } },
    ],
    [
      'missing the session owner',
      { isPending: false, data: { user: { id: 'u' }, session: { id: 's' } } },
    ],
  ])('is false while the session is %s', (_name, session) => {
    expect(isCatalogReadSettled(session, true)).toBe(false);
  });
});
