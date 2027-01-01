import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react-native';
import { useLayoutEffect, type PropsWithChildren } from 'react';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from './rootSessionProofFixture';

export const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const OTHER_WORKSPACE_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const PERMISSIONS = ['products.read', 'products.write'] as const;

/** Synthetic capability proof for the given workspace; the create gate is explicit and default-off. */
export function capabilityFor(
  overrides: Partial<WorkspaceWriteCapabilities> = {}
): WorkspaceWriteCapabilities {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
    currency: 'INR',
    permissions: [...PERMISSIONS],
    canCreateOrder: false,
    canAdjustStock: false,
    canCreateProduct: false,
    ...overrides,
  };
}

/** Synthetic catalog row; ids must be UUIDs for the strict response schema. */
export function catalogRow(id: string, name: string) {
  return { id, name, description: null, category: null, version: 1 };
}

/** Valid 201 body for the product the form creates. */
export function createdBody(productId: string, name = 'Test product') {
  const createdAt = '2026-12-30T10:00:00.000Z';
  const metadata = { version: 1, status: 'active', createdAt, updatedAt: createdAt };
  return {
    product: {
      ...metadata,
      id: productId,
      name,
      currency: 'INR',
      category: null,
      description: null,
      variants: [
        {
          ...metadata,
          id: '6b2c3d4e-5f6a-4b7c-8d8e-0f1a2b3c4d5e',
          productId,
          sku: null,
          label: null,
          salePriceMinor: 1000,
          taxBasisPoints: 0,
          stock: { onHand: 0, reserved: 0, available: 0 },
          details: { regularPriceMinor: 1000, discount: null, options: [] },
        },
      ],
    },
  };
}

export type RouteState = {
  capability: () => WorkspaceWriteCapabilities;
  list: () => ReturnType<typeof catalogRow>[];
  create: () => Promise<Response>;
};

/** Disposable transport: no network. Routes by path and records every call. */
export function createTransport(state: RouteState) {
  const calls: { method: string; path: string; init?: RequestInit }[] = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname, init });
    if (url.pathname.endsWith('/write-capabilities')) return Response.json(state.capability());
    if (url.pathname.endsWith('/products') && method === 'POST') return state.create();
    if (url.pathname.endsWith('/products'))
      return Response.json({ items: state.list(), cursor: null });
    return Response.json({}, { status: 404 });
  });
  return {
    fetchMock,
    calls,
    count: (method: string, suffix: string) =>
      calls.filter((call) => call.method === method && call.path.endsWith(suffix)).length,
  };
}

/** Real client and Query provider over the disposable transport. */
export type ProductRouteAuthorityFixture = ReturnType<typeof createProductRouteAuthorityFixture>;
export function createProductRouteAuthorityFixture(
  readSession: () => { data: { user: { id: string }; session: { id: string } } },
  workspace: () => { id: string; permissions: string[] }
) {
  const selection = createWorkspaceSelectionProof();
  const root = createRootSessionProofFixture(readSession);
  return { selection, root, readSession, workspace };
}

export function createWrapper(
  fetchMock: ReturnType<typeof createTransport>['fetchMock'],
  authority?: ProductRouteAuthorityFixture
) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: PropsWithChildren) {
    const workspace = authority?.workspace();
    const session = authority?.readSession().data;
    const permissions = workspace?.permissions.slice().sort().join(',');
    const workspaceId = workspace?.id;
    const userId = session?.user.id;
    const sessionId = session?.session.id;
    useLayoutEffect(() => {
      if (!authority || !workspaceId || !userId || !sessionId || permissions === undefined) return;
      authority.selection.commit(workspaceId, permissions, {
        userId,
        sessionId,
        client,
      });
      return () => authority.selection.retire();
    }, [workspaceId, permissions, userId, sessionId]);
    const Root = authority?.root.Wrapper;
    return (
      <QueryClientProvider client={cache}>
        <ApiClientProvider client={client}>
          <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
            {Root ? <Root>{children}</Root> : children}
          </ThemeModeProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    );
  };
}

/** Fill the one valid single-variant form and press Create product. */
export async function fillAndCreate(name = 'Test product') {
  await fireEvent.changeText(await screen.findByLabelText('Product name'), name);
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '10');
  await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));
}

/** Fills the draft and opens the read-only review; the caller confirms or edits from there. */
export async function fillAndReview(name = 'Test product', sku?: string) {
  await fireEvent.changeText(await screen.findByLabelText('Product name'), name);
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '10');
  if (sku) await fireEvent.changeText(screen.getByLabelText('SKU for Default variant'), sku);
  await fireEvent.press(screen.getByRole('button', { name: 'Review product' }));
}

/** Fills, reviews and confirms the create in one step. */
export async function fillReviewAndCreate(name = 'Test product', sku?: string) {
  await fillAndReview(name, sku);
  await fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
}
