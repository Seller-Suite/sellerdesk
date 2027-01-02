import { useApiClient } from '@repo/api-client';
import type {
  OperationRecoveryResponse,
  OperationRecoveryToken,
  WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { hashProductCreateRequest } from '@/catalog/createProductRecovery/productRequestHash';
import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import {
  createStagedManualOrderRootBridge,
  createStagedProductRootBridge,
  StagedManualOrderRootHost,
  StagedProductRootHost,
} from '@/operationRecovery/manualProductRecoveryBridge';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';
import {
  installCatalogBrowserProof,
  catalogFixtureNavigation as mockNavigation,
} from '../utils/catalogReadAuthorityFixture';
import { createFakeConnection } from '../utils/connectionFixture';
import { createMemoryBackend } from '../utils/productRecoveryDouble';
import {
  capabilityFor,
  createProductRouteAuthorityFixture,
  createWrapper,
  fillReviewAndCreate,
  WORKSPACE_ID as mockWorkspaceId,
} from '../utils/productsRouteHarness';

const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sessionId = 'staged-session';
const customer = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const variant = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const crypto = jest.requireActual<{ webcrypto: Crypto }>('node:crypto').webcrypto;
const mockPermissions: WorkspaceWriteCapabilities['permissions'] = [
  'orders.read',
  'orders.create',
  'inbox.read',
  'products.read',
  'products.write',
];
let mockCapability = capabilityFor({
  permissions: mockPermissions,
  canCreateOrder: true,
  canCreateProduct: true,
});
const mockReadSession = () => ({
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
});
const mockAuthority = createProductRouteAuthorityFixture(mockReadSession, () => ({
  id: mockWorkspaceId,
  permissions: [...mockPermissions],
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: mockWorkspaceId, permissions: mockPermissions },
    isSelectionReady: true,
    selectionProof: mockAuthority.selection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockReadSession(),
    $store: { atoms: { session: { get: () => mockReadSession(), listen: () => () => undefined } } },
  },
}));
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));
let restoreBrowser: () => void;
let mockPlatform: { restore: () => void };
beforeEach(() => {
  mockPlatform = jest.replaceProperty(Platform, 'OS', 'web');
  restoreBrowser = installCatalogBrowserProof();
  mockCapability = capabilityFor({
    permissions: mockPermissions,
    canCreateOrder: true,
    canCreateProduct: true,
  });
});
afterEach(() => {
  restoreBrowser();
  mockPlatform.restore();
});

function fixture(native = false) {
  const connection = createFakeConnection();
  const backend = createMemoryBackend();
  const pairGuard = createRecoveryKnownPairGuard();
  let receipt: OperationRecoveryResponse | undefined;
  let live = true,
    enabled = true,
    loseDispatch = false,
    holdCookie = false;
  let releaseCookie!: (value: string) => void;
  let enteredCookie!: () => void;
  let cookieStarted = new Promise<void>((r) => {
    enteredCookie = r;
  });
  let cookie = new Promise<string>((r) => {
    releaseCookie = r;
  });
  const routes: string[] = [];
  const same = (a: OperationRecoveryToken, b: OperationRecoveryToken) =>
    a.operationId === b.operationId && a.fingerprint === b.fingerprint;
  const reply = (body: OperationRecoveryToken) =>
    receipt && same(receipt, body)
      ? receipt
      : ({
          operationId: body.operationId,
          fingerprint: body.fingerprint,
          status: 'unknown',
        } as const);
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const route = path.split('/').at(-1)!;
    routes.push(route);
    if (route === 'write-capabilities') return Response.json(mockCapability);
    if (route === 'search')
      return Response.json({
        items: [{ customerId: customer, displayName: 'TEST ONLY customer', phoneLast4: null }],
        hasMore: false,
      });
    if (route === 'variants')
      return Response.json({
        items: [
          {
            id: variant,
            productId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            productName: 'TEST ONLY item',
            label: null,
            sku: null,
            currency: 'INR',
            salePriceMinor: 1000,
            taxBasisPoints: 0,
            onHand: 3,
            reserved: 0,
            available: 3,
            version: 1,
          },
        ],
        cursor: null,
      });
    if (!path.includes('/operation-recovery/')) throw new Error('Unexpected or legacy route');
    expect(init?.cache).toBe('no-store');
    if (native) expect(new Headers(init?.headers).get('cookie')).toBe('synthetic=only');
    const body = JSON.parse(String(init?.body));
    expect(body.expectedMemberId).toBe(mockCapability.memberId);
    const pair = { operationId: body.operationId, fingerprint: body.fingerprint };
    const headers = { 'Cache-Control': 'private, no-store' };
    if (route === 'prepare') {
      receipt = {
        ...pair,
        kind: body.kind,
        workspaceId: mockWorkspaceId,
        memberId: mockCapability.memberId,
        status: 'pending',
      };
      return Response.json(receipt, { headers });
    }
    if (route === 'dispatch') {
      const pending = reply(pair);
      expect(pending.status).toBe('pending');
      expect(pending).toMatchObject({ kind: body.kind });
      receipt = {
        ...pair,
        kind: body.kind,
        workspaceId: mockWorkspaceId,
        memberId: mockCapability.memberId,
        status: 'committed',
      };
      if (loseDispatch) {
        loseDispatch = false;
        throw new Error('TEST ONLY response lost');
      }
      return Response.json(
        {
          ...pair,
          kind: body.kind,
          workspaceId: mockWorkspaceId,
          memberId: mockCapability.memberId,
          ack: 'dispatched',
        },
        { headers }
      );
    }
    if (route === 'fence') {
      const observed = reply(pair);
      if (observed.status === 'pending')
        receipt = { ...observed, status: 'definitive_not_committed' };
    }
    return Response.json(reply(pair), { headers });
  });
  const shared = createSharedRootRecoveryAdapter({
    baseUrl: 'https://synthetic.invalid',
    options: {
      fetch: fetcher,
      auth: {
        usesBrowserCookies: !native,
        getCookie: () => {
          if (holdCookie) {
            enteredCookie();
            return cookie;
          }
          return 'synthetic=only';
        },
        captureRequestCurrent: () => () => true,
      },
    },
    createStore: (reader) => createDeviceRecoveryStore(backend, reader),
    pairGuard,
  })!;
  const input = {
    capability: mockCapability,
    isCapabilityCurrent: (proof: WorkspaceWriteCapabilities) => proof === mockCapability,
    connection: connection.proof,
    isOpeningCurrent: () => live,
    isStagedCurrent: () => live,
    isDispatchCurrent: () => enabled,
  };
  const noOp = () => undefined;
  function Harness({ kind }: { kind: 'manual' | 'product' }) {
    const capture = useRootRecoveryCapture();
    const begin = useFreshRecoveryAction();
    const client = useApiClient();
    const [manual, setManual] =
      useState<ReturnType<typeof createStagedManualOrderRootBridge>>(null);
    const [product, setProduct] = useState<ReturnType<typeof createStagedProductRootBridge>>(null);
    useEffect(() => {
      if (kind === 'manual') {
        const b = createStagedManualOrderRootBridge({
          shared,
          capture,
          begin,
          input: { ...input, capability: mockCapability },
          crypto,
        });
        setManual(b);
        return () => b?.retire();
      }
      const b = createStagedProductRootBridge({
        shared,
        capture,
        begin,
        input: { ...input, capability: mockCapability },
        client,
        hashRequest: (w, m, body) => hashProductCreateRequest(w, m, body, crypto.subtle),
        createToken: (kind, hash) => createSecureRecoveryToken(kind, hash, crypto),
      });
      setProduct(b);
      return () => b?.retire();
    }, [capture, begin, client, kind]);
    return kind === 'manual' ? (
      <StagedManualOrderRootHost
        bridge={manual}
        openId="manual"
        connection={connection.proof}
        onAccessLost={noOp}
        onRefreshOrders={noOp}
      />
    ) : (
      <StagedProductRootHost bridge={product} openId="product" isOpeningCurrent={() => live} />
    );
  }
  const mount = async (kind: 'manual' | 'product') =>
    render(<Harness kind={kind} />, { wrapper: createWrapper(fetcher, mockAuthority) });
  return {
    mount,
    routes,
    backend,
    shared,
    connection,
    holdCookie: () => {
      holdCookie = true;
      cookieStarted = new Promise<void>((r) => {
        enteredCookie = r;
      });
      cookie = new Promise<string>((r) => {
        releaseCookie = r;
      });
    },
    waitCookie: () => cookieStarted,
    releaseCookie: () => releaseCookie('synthetic=only'),
    lose: () => {
      loseDispatch = true;
    },
    retire: () => {
      live = false;
    },
    disable: () => {
      enabled = false;
    },
  };
}
async function fillOrder() {
  await fireEvent.changeText(await screen.findByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + customer));
  await fireEvent.press(await screen.findByTestId('product-picker-variant-' + variant));
  await fireEvent.press(screen.getByTestId('order-fulfilment-method-pickup'));
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '0');
  await fireEvent.press(screen.getByTestId('draft-review'));
}
it('mounted product uses typed shared dispatch exactly once and resolves a lost response by status', async () => {
  const f = fixture();
  f.lose();
  await f.mount('product');
  await fillReviewAndCreate('TEST ONLY');
  await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
  await screen.findByText(
    'The previous product was saved. Check the catalog before creating another.'
  );
  expect(f.routes.filter((x) => x === 'write-capabilities')).toHaveLength(3);
  expect(f.routes.filter((x) => x === 'prepare')).toHaveLength(1);
  expect(f.routes.filter((x) => x === 'dispatch')).toHaveLength(1);
  expect(f.routes).toContain('status');
  expect(f.routes).not.toContain('products');
  expect(f.backend.raw()).toBeNull();
});
it('mounted manual order uses the same typed bridge with native credential transport and no legacy writer', async () => {
  const f = fixture(true);
  f.lose();
  await f.mount('manual');
  await screen.findByTestId('manual-order-draft');
  await fillOrder();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
  await screen.findByText(
    'An order was already created from this opening. Start a new order to create another.'
  );
  expect(f.routes.filter((x) => x === 'write-capabilities')).toHaveLength(3);
  expect(f.routes.filter((x) => x === 'prepare')).toHaveLength(1);
  expect(f.routes.filter((x) => x === 'dispatch')).toHaveLength(1);
  expect(f.routes).toContain('status');
  expect(f.routes).not.toContain('orders');
  expect(f.backend.raw()).toBeNull();
});
it('manual feature refuses to reprepare or fence a restored product pair from the same shared slot', async () => {
  const f = fixture();
  f.lose();
  const v = await f.mount('product');
  await fillReviewAndCreate('TEST ONLY');
  await screen.findByRole('button', { name: 'Check status' });
  expect(f.backend.raw()).not.toBeNull();
  await v.unmount();
  await f.mount('manual');
  await fireEvent.press(
    await screen.findByRole('button', { name: 'Cancel unresolved attempt if not committed' })
  );
  expect(f.routes.filter((x) => x === 'prepare')).toHaveLength(1);
  expect(f.routes.filter((x) => x === 'dispatch')).toHaveLength(1);
  expect(f.routes).not.toContain('fence');
  expect(f.backend.raw()).not.toBeNull();
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
});

it('after rollback, a fresh recovery-only mounted product host resolves the exact receipt without preparing again', async () => {
  const f = fixture();
  f.lose();
  const old = await f.mount('product');
  await fillReviewAndCreate('TEST ONLY');
  await screen.findByRole('button', { name: 'Check status' });
  await old.unmount();
  mockCapability = { ...mockCapability, canCreateProduct: false };
  f.disable();
  await f.mount('product');
  expect(screen.queryByLabelText('Product name')).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
  await screen.findByText(
    'The previous product was saved. Check the catalog before creating another.'
  );
  expect(f.backend.raw()).toBeNull();
  expect(f.routes.filter((x) => x === 'prepare')).toHaveLength(1);
  expect(f.routes.filter((x) => x === 'dispatch')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
});

it('retiring feature lifetime while native status credentials are held prevents the actual SDK status dispatch', async () => {
  const f = fixture(true);
  f.lose();
  await f.mount('manual');
  await fillOrder();
  await fireEvent.press(screen.getByTestId('draft-create'));
  const check = await screen.findByRole('button', { name: 'Check status' });
  const prior = f.routes.filter((x) => x === 'status').length;
  f.holdCookie();
  const press = fireEvent.press(check);
  await f.waitCookie();
  f.retire();
  f.releaseCookie();
  await press;
  expect(f.routes.filter((x) => x === 'status')).toHaveLength(prior);
  expect(f.backend.raw()).not.toBeNull();
});

it.each(['manual', 'product'] as const)(
  'legacy write capability true but independently closed staged admission hides the empty-slot %s editor',
  async (kind) => {
    const f = fixture();
    f.disable();
    await f.mount(kind);
    await screen.findByRole('alert');
    expect(mockCapability.canCreateOrder).toBe(true);
    expect(mockCapability.canCreateProduct).toBe(true);
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(f.routes).not.toContain('prepare');
    expect(f.routes).not.toContain('dispatch');
    expect(f.backend.raw()).toBeNull();
  }
);

it.each(['manual', 'product'] as const)(
  'legacy write capability true but independently closed staged admission resolves an existing %s pair without exposing an editor',
  async (kind) => {
    const f = fixture();
    f.lose();
    const first = await f.mount(kind);
    if (kind === 'manual') {
      await fillOrder();
      await fireEvent.press(screen.getByTestId('draft-create'));
    } else await fillReviewAndCreate('TEST ONLY');
    await screen.findByRole('button', { name: 'Check status' });
    await first.unmount();
    f.disable();
    await f.mount(kind);
    await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
    if (kind === 'manual') await screen.findByRole('button', { name: 'Refresh Orders' });
    else
      await screen.findByText(
        'The previous product was saved. Check the catalog before creating another.'
      );
    expect(mockCapability.canCreateOrder).toBe(true);
    expect(mockCapability.canCreateProduct).toBe(true);
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(f.routes.filter((x) => x === 'prepare')).toHaveLength(1);
    expect(f.routes.filter((x) => x === 'dispatch')).toHaveLength(1);
    expect(f.backend.raw()).toBeNull();
  }
);
