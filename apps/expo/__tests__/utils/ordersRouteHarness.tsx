import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import {
  IDEMPOTENCY_KEY_HEADER,
  type Permission,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

// Synthetic, reserved identifiers only; nothing here is real customer, catalog or payment data.
export const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_WORKSPACE_ID = '99999999-9999-4999-8999-999999999999';
export const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
export const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
export const OTHER_CUSTOMER_ID = '66666666-6666-4666-8666-666666666666';
export const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
export const LISTED_ORDER_ID = '77777777-7777-4777-8777-777777777777';
export const CREATED_ORDER_ID = '88888888-8888-4888-8888-888888888888';
export const PERMISSIONS: Permission[] = [
  'orders.read',
  'orders.create',
  'inbox.read',
  'products.read',
];
export const PREFIX = `/api/workspaces/${WORKSPACE_ID}`;
const STAMP = '2026-12-30T10:00:00.000Z';

/** Synthetic capability proof; the order gate is explicit and default-off. */
export function capabilityFor(
  overrides: Partial<WorkspaceWriteCapabilities> = {}
): WorkspaceWriteCapabilities {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    currency: 'INR',
    permissions: PERMISSIONS,
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
    ...overrides,
  };
}

/** One listed order for the landing, which stays the read-only list. */
export function listedOrder(orderNumber = 'ORD-000001', id = LISTED_ORDER_ID) {
  return {
    id,
    orderNumber,
    customerId: OTHER_CUSTOMER_ID,
    conversationId: null,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    lineCount: 1,
    unitCount: 1,
    totalMinor: 900,
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 900 },
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** The authoritative 201 receipt for the draft the tests walk: one unit, pickup, no shipping charge. */
export function createdOrderBody(customerId = CUSTOMER_ID, orderNumber = 'ORD-000002') {
  return {
    order: {
      id: CREATED_ORDER_ID,
      version: 1,
      orderNumber,
      customerId,
      conversationId: null,
      currency: 'INR',
      status: 'new',
      paymentStatus: 'unpaid',
      fulfilmentStatus: 'unfulfilled',
      returnStatus: 'none',
      fulfilmentMethod: 'pickup',
      items: [
        {
          lineId: '55555555-5555-4555-8555-555555555555',
          variantId: VARIANT_ID,
          productName: 'TEST-ONLY item',
          variantLabel: null,
          sku: null,
          quantity: 1,
          unitPriceMinor: 900,
          taxBasisPoints: 0,
          discountMinor: 0,
          grossMinor: 900,
          netMinor: 900,
          taxMinor: 0,
          totalMinor: 900,
        },
      ],
      totals: {
        subtotalMinor: 900,
        discountMinor: 0,
        taxMinor: 0,
        shippingMinor: 0,
        totalMinor: 900,
      },
      shippingAddress: null,
      notes: null,
      createdAt: STAMP,
      updatedAt: STAMP,
    },
  };
}

export type RouteState = {
  capability: () => WorkspaceWriteCapabilities | Response | Promise<Response>;
  list: () => ReturnType<typeof listedOrder>[] | Response | Promise<Response>;
  create: () => Promise<Response>;
  /** Result of an explicit text search; an empty page unless a test supplies one. */
  search?: () => ReturnType<typeof listedOrder>[];
  /** Body of a single-order detail read; absent unless a test mounts the real detail screen. */
  detail?: () => unknown;
};

export type RecordedCall = {
  method: string;
  path: string;
  key: string | null;
  cache: RequestCache | undefined;
  body: string | undefined;
};

/** Disposable transport: no network, no live service. Routes by path and records every call. */
export function createTransport(state: RouteState) {
  const calls: RecordedCall[] = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    calls.push({
      method,
      path,
      key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
      cache: init?.cache,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (path.endsWith('/write-capabilities') && method === 'GET') {
      const value = state.capability();
      return value instanceof Response || value instanceof Promise ? value : Response.json(value);
    }
    if (path.endsWith('/order-customers/search') && method === 'POST')
      return Response.json({
        items: [
          { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Customer', phoneLast4: null },
          { customerId: OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Other', phoneLast4: null },
        ],
        hasMore: false,
      });
    if (path.endsWith('/products/variants') && method === 'GET')
      return Response.json({
        items: [
          {
            id: VARIANT_ID,
            productId: '55555555-5555-4555-8555-555555555556',
            productName: 'TEST-ONLY item',
            label: null,
            sku: null,
            currency: 'INR',
            salePriceMinor: 900,
            taxBasisPoints: 0,
            onHand: 3,
            reserved: 0,
            available: 3,
            version: 1,
          },
        ],
        cursor: null,
      });
    if (path.endsWith('/orders/search') && method === 'POST')
      return Response.json({ items: state.search?.() ?? [], nextCursor: null });
    if (state.detail && /\/orders\/[^/]+$/.test(path) && method === 'GET')
      return Response.json(state.detail());
    if (path.endsWith('/orders') && method === 'POST') return state.create();
    if (path.endsWith('/orders') && method === 'GET') {
      const value = state.list();
      return value instanceof Response || value instanceof Promise
        ? value
        : Response.json({ items: value, nextCursor: null });
    }
    return Response.json({}, { status: 404 });
  });
  return {
    fetchMock,
    calls,
    count: (method: string, suffix: string) =>
      calls.filter((call) => call.method === method && call.path.endsWith(suffix)).length,
  };
}

let activeClient: ApiClient | undefined;

/** The client the latest wrapper provides; the synthetic selection proof binds its actor authority to it. */
export function getActiveClient(): ApiClient | undefined {
  return activeClient;
}

/** One Query cache and a swappable real client over the disposable transport. */
export function createWrapper(fetchMock: ReturnType<typeof createTransport>['fetchMock']) {
  const holder: { client: ApiClient } = {
    client: createApiClient('http://api.test', { fetch: fetchMock }),
  };
  activeClient = holder.client;
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    replaceClient() {
      holder.client = createApiClient('http://api.test', { fetch: fetchMock });
      activeClient = holder.client;
    },
    Wrapper({ children }: PropsWithChildren) {
      return (
        <QueryClientProvider client={cache}>
          <ApiClientProvider client={holder.client}>
            <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
              {children}
            </ThemeModeProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      );
    },
  };
}

/** Search for and choose a saved customer through the visible picker. */
export async function chooseCustomer(customerId = CUSTOMER_ID) {
  await fireEvent.changeText(await screen.findByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  await fireEvent.press(await screen.findByTestId(`customer-picker-result-${customerId}`));
}

/** Reach the review step using only visible user actions. */
export async function reviewDraft(customerId = CUSTOMER_ID) {
  await chooseCustomer(customerId);
  await fireEvent.press(await screen.findByTestId(`product-picker-variant-${VARIANT_ID}`));
  await fireEvent.press(screen.getByTestId('order-fulfilment-method-pickup'));
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '0');
  await fireEvent.press(screen.getByTestId('draft-review'));
}
