// Synthetic transport, fixtures and providers for the route accessibility acceptance tests. The real Hono RPC client talks to
// a fake fetch whose bodies are validated by the same contract schemas the client parses with. No network, provider or live data.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  catalogProductsPageSchema,
  catalogVariantsPageSchema,
  compatibleOrderDetailResponseSchema,
  listOrdersResponseSchema,
  paymentHistoryResponseSchema,
  stockHistoryResponseSchema,
  WorkspaceRole,
  workspaceWriteCapabilitiesSchema,
  type Permission,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { within } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';

import { createConnectivityMonitor } from '@/providers/connectivity';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { createRootSessionProofFixture } from './rootSessionProofFixture';

import { createMemoryStorage, createTestQueryClient } from './shellTestProviders';

/** Builds a valid v4 UUID from a small number so fixtures stay readable and contract-valid. */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const ACME = uuid(1);
export const ORDER_ACME = uuid(11);
export const PRODUCT_ACME = uuid(21);
export const VARIANT_IN_STOCK = uuid(31);
export const VARIANT_OUT_OF_STOCK = uuid(32);
export const MEMBER = uuid(41);
export const PAYMENT_ONE = uuid(51);
export const MOVEMENT_ONE = uuid(61);

export const READ_ONLY_PERMISSIONS: Permission[] = ['orders.read', 'products.read'];

/** One workspace the signed-in synthetic member belongs to, with the permissions a test grants. */
export function buildWorkspaces(permissions: Permission[]): readonly WorkspaceListItem[] {
  return [
    { id: ACME, name: 'Acme', timezone: 'Asia/Kolkata', role: WorkspaceRole.AGENT, permissions },
  ];
}

export const acmeDetail = {
  id: ORDER_ACME,
  version: 3,
  orderNumber: 'ORD-000101',
  customerId: uuid(71),
  conversationId: null,
  currency: 'INR',
  status: 'shipped',
  paymentStatus: 'partially_paid',
  fulfilmentStatus: 'shipped',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [
    {
      lineId: uuid(81),
      variantId: VARIANT_IN_STOCK,
      productName: 'TEST-ONLY Linen shirt',
      variantLabel: 'Blue / M',
      sku: 'LIN-BLU-M',
      quantity: 2,
      unitPriceMinor: 12000,
      taxBasisPoints: 0,
      discountMinor: 0,
      grossMinor: 24000,
      netMinor: 24000,
      taxMinor: 0,
      totalMinor: 24000,
    },
  ],
  totals: {
    subtotalMinor: 24000,
    discountMinor: 0,
    taxMinor: 0,
    shippingMinor: 0,
    totalMinor: 24000,
  },
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550101',
    line1: 'TEST-ONLY 1 Example Road',
    city: 'TEST City',
    state: 'TS',
    postalCode: '00000',
    country: 'US',
  },
  notes: null,
  createdAt: '2026-12-28T09:00:00.000Z',
  updatedAt: '2026-12-29T09:00:00.000Z',
  payment: { paidMinor: 20000, refundedMinor: 5000, netPaidMinor: 15000, remainingMinor: 9000 },
};

/** The list row an order detail corresponds to; the list never carries lines, address or notes. */
export function toListRow(detail: typeof acmeDetail) {
  const { id, orderNumber, customerId, conversationId, currency, status, payment } = detail;
  return {
    id,
    orderNumber,
    customerId,
    conversationId,
    currency,
    status,
    paymentStatus: detail.paymentStatus,
    fulfilmentStatus: detail.fulfilmentStatus,
    returnStatus: detail.returnStatus,
    lineCount: 1,
    unitCount: detail.items[0]!.quantity,
    totalMinor: detail.totals.totalMinor,
    payment,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

const catalogProduct = {
  id: PRODUCT_ACME,
  name: 'TEST-ONLY Linen shirt',
  description: 'TEST-ONLY description',
  category: 'TEST-ONLY Apparel',
  version: 1,
};
const inStockVariant = {
  id: VARIANT_IN_STOCK,
  productId: PRODUCT_ACME,
  productName: 'TEST-ONLY Linen shirt',
  sku: 'LIN-BLU-M',
  label: 'Blue / M',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};
const outOfStockVariant = {
  ...inStockVariant,
  id: VARIANT_OUT_OF_STOCK,
  sku: 'LIN-RED-L',
  label: 'Red / L',
  onHand: 0,
  reserved: 0,
  available: 0,
};
const stockMovement = {
  id: MOVEMENT_ONE,
  kind: 'deduct',
  source: 'order',
  occurredAt: '2026-12-30T10:00:00.000Z',
  variant: {
    id: VARIANT_IN_STOCK,
    productId: PRODUCT_ACME,
    productName: 'TEST-ONLY Linen shirt',
    variantLabel: 'Blue / M',
    sku: 'LIN-BLU-M',
  },
  onHandDelta: -2,
  reservedDelta: -2,
  availableDelta: 0,
  availableBefore: null,
  availableAfter: null,
  order: { id: ORDER_ACME, orderNumber: 'ORD-000101' },
  actor: { memberId: MEMBER, displayName: 'TEST-ONLY actor' },
  note: null,
};

/** A synthetic error response in the API's error envelope. */
export function failure(status: number, code = 'internal_error') {
  return Response.json({ error: { code, message: 'TEST-ONLY failure' } }, { status });
}

/** A response that never arrives, to hold a screen in its loading state. */
export function neverResolves() {
  return new Promise<Response>(() => undefined);
}

type SyntheticRequest = { workspaceId: string; route: string; url: URL };
export type SyntheticOverride = (
  request: SyntheticRequest
) => Response | Promise<Response> | undefined;

/** Builds a typed client over a fake fetch; an override can answer, delay or fail any route, and everything else is served from fixtures. */
export function createSyntheticApi() {
  const state = {
    override: undefined as SyntheticOverride | undefined,
    orders: [toListRow(acmeDetail)] as ReturnType<typeof toListRow>[],
    products: [catalogProduct] as (typeof catalogProduct)[],
    variants: [inStockVariant, outOfStockVariant] as (typeof inStockVariant)[],
    movements: [stockMovement] as (typeof stockMovement)[],
    unexpected: [] as string[],
    orderMemberships: null as readonly WorkspaceListItem[] | null,
  };

  /** Answers one synthetic request, validating each fixture with the contract the real client parses it with. */
  function serve(url: URL): Response | Promise<Response> {
    const [, api, workspaces, workspaceId = '', ...rest] = url.pathname.split('/');
    const route = rest.join('/');
    const custom = state.override?.({ workspaceId, route, url });
    if (custom) return custom;
    if (
      api === 'api' &&
      workspaces === 'workspaces' &&
      route === 'write-capabilities' &&
      state.orderMemberships
    ) {
      const membership = state.orderMemberships.find((item) => item.id === workspaceId);
      return membership
        ? Response.json(
            workspaceWriteCapabilitiesSchema.parse({
              workspaceId,
              memberId: MEMBER,
              permissions: membership.permissions,
              currency: 'INR',
              canCreateOrder: false,
              canCreateProduct: false,
              canAdjustStock: false,
            })
          )
        : Response.json({}, { status: 404 });
    }
    if (api === 'api' && workspaces === 'workspaces' && workspaceId === ACME) {
      if (route === 'orders') {
        return Response.json(
          listOrdersResponseSchema.parse({ items: state.orders, nextCursor: null })
        );
      }
      if (route === `orders/${ORDER_ACME}`) {
        return Response.json(compatibleOrderDetailResponseSchema.parse({ order: acmeDetail }));
      }
      if (route === `orders/${ORDER_ACME}/payment-history`) {
        const page = {
          items: [
            {
              id: PAYMENT_ONE,
              kind: 'payment',
              amountMinor: 15000,
              method: 'upi',
              recordedByMemberId: MEMBER,
              recordedAt: '2026-12-28T10:00:00.000Z',
            },
          ],
          nextCursor: null,
        };
        return Response.json(paymentHistoryResponseSchema.parse(page));
      }
      if (route === 'products') {
        const query = url.searchParams.get('q');
        const items = query
          ? state.products.filter((product) => product.name.includes(query))
          : state.products;
        return Response.json(catalogProductsPageSchema.parse({ items, cursor: null }));
      }
      if (route === 'products/variants') {
        const query = url.searchParams.get('q');
        const items = query
          ? state.variants.filter((variant) => variant.sku.includes(query))
          : state.variants;
        return Response.json(catalogVariantsPageSchema.parse({ items, cursor: null }));
      }
      if (route === 'inventory/stock-movements') {
        return Response.json(
          stockHistoryResponseSchema.parse({
            items: state.movements,
            access: { order: true, actor: true, note: true },
            nextCursor: null,
          })
        );
      }
    }
    state.unexpected.push(`${api}/${workspaces}/${workspaceId}/${route}`);
    return Response.json({ error: { code: 'not_found', message: 'Unexpected' } }, { status: 404 });
  }

  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async (input) =>
    serve(new URL(String(input)))
  );
  const transport = createApiClient('http://api.test', { fetch: fetchMock });

  /** Every request the typed client sent, with its parsed URL and method. */
  const requests = () =>
    fetchMock.mock.calls.map(([input, init]) => ({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
    }));
  /** The requests sent to one workspace route, such as `orders` or `products/variants`. */
  const requestsTo = (route: string) =>
    requests().filter(({ url }) => url.pathname === `/api/workspaces/${ACME}/${route}`);

  return { state, fetchMock, transport, requests, requestsTo };
}

export type SyntheticApi = ReturnType<typeof createSyntheticApi>;

/** Lets a test change the member's workspace list, for example to revoke a permission while a screen is open. */
export type SessionControls = { setWorkspaces: (next: readonly WorkspaceListItem[]) => void };

/** A positive native connectivity fixture from the real monitor, not a default-online assumption.
 * The accessibility callers own its start/stop lifetime; route admission remains real. */
export function createAccessibilityNativeConnection() {
  return createConnectivityMonitor({
    fetch: async () => ({ isConnected: true, isServiceReachable: true }),
    subscribe: () => () => undefined,
  });
}

/** The real workspace provider, query client and typed transport that the app stack gives every workspace route. */
export function createSessionHarness(
  api: SyntheticApi,
  permissions: Permission[],
  ordersAuthority?: { read: () => unknown; sessionId: () => string | undefined }
) {
  const root = ordersAuthority ? createRootSessionProofFixture(ordersAuthority.read) : null;
  const queryClient: QueryClient = createTestQueryClient();
  const { storage } = createMemoryStorage();
  const themeStorage = { read: () => 'light' as const, write: jest.fn() };
  const controls: SessionControls = { setWorkspaces: () => undefined };

  /** Wraps a route in the providers it runs under in the app. */
  function SessionWrapper({ children }: PropsWithChildren) {
    const [workspaces, setWorkspaces] = useState(() => buildWorkspaces(permissions));
    useLayoutEffect(() => {
      controls.setWorkspaces = (next) => {
        if (ordersAuthority) api.state.orderMemberships = next;
        setWorkspaces(next);
      };
    }, []);
    if (ordersAuthority) api.state.orderMemberships = workspaces;
    const workspace = (
      <WorkspaceProvider storage={storage} userId="TEST-ONLY user" workspaces={workspaces}>
        {children}
      </WorkspaceProvider>
    );
    return (
      <ThemeModeProvider storage={themeStorage}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={api.transport}>
            {root && ordersAuthority ? (
              <root.Wrapper>
                <WorkspaceSelectionHostProvider
                  sessionId={ordersAuthority.sessionId()}
                  client={api.transport}
                >
                  {workspace}
                </WorkspaceSelectionHostProvider>
              </root.Wrapper>
            ) : (
              workspace
            )}
          </ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    );
  }

  return { SessionWrapper, queryClient, controls };
}

/** True when a control has a non-empty accessible name: its label, or visible text inside it. */
export function hasAccessibleName(node: Parameters<typeof within>[0]): boolean {
  const label = node.props.accessibilityLabel ?? node.props['aria-label'];
  if (typeof label === 'string' && label.trim().length > 0) return true;
  return within(node).queryAllByText(/\S/).length > 0;
}
