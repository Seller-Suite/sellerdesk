import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER, type WorkspaceWriteCapabilities } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CreateProductHost } from '@/catalog/createProductScreen/createProductHost';
import { createProductSubmission } from '@/catalog/createProductSubmission/createProductSubmission';

const proof: WorkspaceWriteCapabilities = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
  currency: 'INR',
  permissions: ['products.write'],
  canCreateOrder: false,
  canAdjustStock: false,
  canCreateProduct: true,
};
// The explicit legacy coordinator fixtures render this staged host outside a navigation container.
// Supply a synthetic focused visit without bypassing the actual-route root/selection/connection tests.
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));
let mockReady = true;
let mockSession = 'session';
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: proof.workspaceId, permissions: proof.permissions },
    isSelectionReady: mockReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: 'test' }, session: { id: mockSession, userId: 'test' } },
    }),
  },
}));
beforeEach(() => {
  mockReady = true;
  mockSession = 'session';
});

/** Use the real Query observer, typed capability fetch and typed create client with a disposable transport. */
function setup() {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const key = jest.fn(() => 'test-only-key');
  const owner = createProductSubmission(key);
  // Keep providers alive across opens.
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={cache}>
        <ApiClientProvider client={client}>
          <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
            {children}
          </ThemeModeProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    );
  }
  const host = (id: string | null) => <CreateProductHost owner={owner} openId={id} />;
  const mount = () => render(host('first'), { wrapper: Wrapper });
  return { fetchMock, key, owner, host, mount, cache };
}

/** Fill a valid single variant and ask to create it. */
async function submit() {
  await fireEvent.changeText(await screen.findByLabelText('Product name'), 'Test product');
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '10');
  await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));
}

it.each([null, 'USD', 'INR'])(
  'rejects missing, unsupported or disabled currency proof %s',
  async (currency) => {
    const { fetchMock, mount, key } = setup();
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...proof, currency, canCreateProduct: currency !== 'INR' })
    );
    await mount();
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(key).not.toHaveBeenCalled();
  }
);

it.each([401, 403, 404])('blocks a previously enabled visit on fresh HTTP %i', async (status) => {
  const { fetchMock, mount, key } = setup();
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockResolvedValueOnce(Response.json({}, { status }));
  await mount();
  await submit();
  await screen.findByRole('alert');
  expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET']);
  expect(key).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Product name')).toBeNull();
});

it('checks before each write and preserves the original bytes and key through a delayed retry', async () => {
  const { fetchMock, mount, key, owner } = setup();
  let finish!: (value: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockResolvedValueOnce(Response.json(proof))
    .mockRejectedValueOnce(new Error('lost'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await mount();
  await submit();
  await fireEvent.press(await screen.findByRole('button', { name: 'Retry same request' }));
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(screen.getByLabelText('Product name')).toBeDisabled();
  await act(async () => {
    finish(Response.json(proof));
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
  expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
    'GET',
    'GET',
    'POST',
    'GET',
    'POST',
  ]);
  const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(posts[0][1]?.body).toEqual(posts[1][1]?.body);
  expect(posts.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))).toEqual([
    'test-only-key',
    'test-only-key',
  ]);
  expect(key).toHaveBeenCalledTimes(1);
  expect(owner.needsReconciliation()).toBe(true);
});

it('cancels a pending check on session replacement and drops the old draft', async () => {
  const { fetchMock, mount, key, host } = setup();
  let finish!: (value: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(Response.json(proof));
  const view = await mount();
  await submit();
  mockSession = 'next';
  await view.rerender(host('first'));
  await act(async () => {
    finish(Response.json(proof));
  });
  expect((await screen.findByLabelText('Product name')).props.value).toBe('');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(key).not.toHaveBeenCalled();
});

it('does not infer availability from an old visit or query cache', async () => {
  const { fetchMock, mount, host, cache } = setup();
  mockReady = false;
  cache.setQueryData(['workspace-write-capabilities'], proof);
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockResolvedValueOnce(Response.json({ ...proof, canCreateProduct: false }));
  const view = await mount();
  expect(fetchMock).not.toHaveBeenCalled();
  mockReady = true;
  await view.rerender(host('first'));
  await screen.findByLabelText('Product name');
  await view.rerender(host(null));
  await view.rerender(host('second'));
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('retains uncertainty if a fresh retry proof belongs to a replacement member', async () => {
  const { fetchMock, mount, owner, key } = setup();
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockResolvedValueOnce(Response.json(proof))
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(
      Response.json({ ...proof, memberId: '9dbbc3a4-939c-4043-874e-15ef064131e0' })
    );
  await mount();
  await submit();
  await fireEvent.press(await screen.findByRole('button', { name: 'Retry same request' }));
  await screen.findByRole('alert');
  expect(owner.needsReconciliation()).toBe(true);
  expect(key).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
    'GET',
    'GET',
    'POST',
    'GET',
  ]);
  expect(screen.queryByLabelText('Product name')).toBeNull();
});

it('accepts a server-confirmed replay only after a delayed live capability read', async () => {
  const { fetchMock, mount, owner, key } = setup();
  let finish!: (value: Response) => void;
  const id = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const createdAt = '2026-12-30T10:00:00.000Z';
  const metadata = { version: 1, status: 'active', createdAt, updatedAt: createdAt };
  const product = {
    ...metadata,
    id,
    name: 'Test product',
    currency: 'INR',
    category: null,
    description: null,
    variants: [
      {
        ...metadata,
        id: '6b2c3d4e-5f6a-4b7c-8d8e-0f1a2b3c4d5e',
        productId: id,
        sku: null,
        label: null,
        salePriceMinor: 1000,
        taxBasisPoints: 0,
        stock: { onHand: 0, reserved: 0, available: 0 },
        details: { regularPriceMinor: 1000, discount: null, options: [] },
      },
    ],
  };
  fetchMock
    .mockResolvedValueOnce(Response.json(proof))
    .mockResolvedValueOnce(Response.json(proof))
    .mockRejectedValueOnce(new Error('lost'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(Response.json({ product }));
  await mount();
  await submit();
  await fireEvent.press(await screen.findByRole('button', { name: 'Retry same request' }));
  expect(screen.queryByText(/Previously saved/)).toBeNull();
  await act(async () => {
    finish(Response.json(proof));
  });
  expect(await screen.findByText('Previously saved · Test product')).toBeOnTheScreen();
  expect(owner.needsReconciliation()).toBe(false);
  expect(key).toHaveBeenCalledTimes(1);
});

describe('terminal opens across a temporary host remount', () => {
  const createdAt = '2026-12-30T10:00:00.000Z';
  const metadata = { version: 1, status: 'active', createdAt, updatedAt: createdAt };

  /** Build a valid 201 body for the product the form creates. */
  function createdProduct(productId: string) {
    return {
      ...metadata,
      id: productId,
      name: 'Test product',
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
    };
  }

  /** Answer capability reads with the proof and each write with the next queued status. */
  function route(fetchMock: ReturnType<typeof setup>['fetchMock'], writes: number[]) {
    let created = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return Response.json(proof);
      const status = writes.shift() ?? 500;
      if (status !== 201) return Response.json({}, { status });
      created++;
      const productId = `5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4${created}`;
      return Response.json({ product: createdProduct(productId) }, { status });
    });
  }

  /** Count writes sent to the transport. */
  function posts(fetchMock: ReturnType<typeof setup>['fetchMock']) {
    return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  }

  const temporaryLosses = {
    'a null open': async (
      view: Awaited<ReturnType<ReturnType<typeof setup>['mount']>>,
      host: ReturnType<typeof setup>['host']
    ) => {
      await view.rerender(host(null));
      await view.rerender(host('first'));
    },
    'a readiness refresh': async (
      view: Awaited<ReturnType<ReturnType<typeof setup>['mount']>>,
      host: ReturnType<typeof setup>['host']
    ) => {
      mockReady = false;
      await view.rerender(host('first'));
      mockReady = true;
      await view.rerender(host('first'));
    },
    'a provider remount': async (
      view: Awaited<ReturnType<ReturnType<typeof setup>['mount']>>,
      _host: ReturnType<typeof setup>['host'],
      remount: () => Promise<unknown>
    ) => {
      await view.unmount();
      await remount();
    },
  };

  it.each(Object.entries(temporaryLosses))(
    'does not create a second product for the same open after %s',
    async (_name, lose) => {
      const { fetchMock, mount, key, owner, host } = setup();
      let sequence = 0;
      key.mockImplementation(() => `test-only-key-${++sequence}`);
      route(fetchMock, [201, 201]);
      const view = await mount();
      await submit();
      expect(await screen.findByText('Product created · Test product')).toBeOnTheScreen();
      await lose(view, host, mount);
      await submit();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Product creation is unavailable for this workspace.'
      );
      expect(posts(fetchMock)).toHaveLength(1);
      expect(key).toHaveBeenCalledTimes(1);
      expect(owner.needsReconciliation()).toBe(false);
    }
  );

  it.each(Object.entries(temporaryLosses))(
    'keeps a denied open denied after %s',
    async (_name, lose) => {
      const { fetchMock, mount, key, host } = setup();
      let sequence = 0;
      key.mockImplementation(() => `test-only-key-${++sequence}`);
      route(fetchMock, [403, 201]);
      const view = await mount();
      await submit();
      await screen.findByRole('alert');
      await lose(view, host, mount);
      await submit();
      await screen.findByRole('alert');
      expect(posts(fetchMock)).toHaveLength(1);
      expect(key).toHaveBeenCalledTimes(1);
    }
  );

  it('allows another product only from a globally fresh open with a new key', async () => {
    const { fetchMock, mount, key, host } = setup();
    let sequence = 0;
    key.mockImplementation(() => `test-only-key-${++sequence}`);
    route(fetchMock, [201, 201]);
    const view = await mount();
    await submit();
    await screen.findByText('Product created · Test product');
    await view.rerender(host(null));
    await view.rerender(host('second'));
    await submit();
    await screen.findByText('Product created · Test product');
    expect(posts(fetchMock)).toHaveLength(2);
    expect(
      posts(fetchMock).map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
    ).toEqual(['test-only-key-1', 'test-only-key-2']);
  });

  it('keeps an uncertain create latched across a temporary remount', async () => {
    const { fetchMock, mount, key, owner, host } = setup();
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return Response.json(proof);
      throw new Error('lost');
    });
    const view = await mount();
    await submit();
    await screen.findByRole('button', { name: 'Retry same request' });
    await view.rerender(host(null));
    await view.rerender(host('first'));
    expect(owner.needsReconciliation()).toBe(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Check the catalog/);
    expect(posts(fetchMock)).toHaveLength(1);
    expect(key).toHaveBeenCalledTimes(1);
  });
});
