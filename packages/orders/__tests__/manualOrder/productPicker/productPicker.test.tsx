import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { PressableProps } from '@repo/ui';

import {
  PRODUCT_PICKER_PAGE_SIZE,
  PRODUCT_PICKER_STRINGS as copy,
} from '../../../src/manualOrder/productPicker/constants';
import { ManualOrderProductPicker } from '../../../src/manualOrder/productPicker/productPicker';
import type {
  ManualOrderProductPickerProps,
  ProductPickerVariant,
} from '../../../src/manualOrder/productPicker/types';

// Preserve the real shared Pressable, while recording its transient event handler so regressions
// can reproduce a queued/retained native press after the row was replaced or unmounted.
const mockRowPresses = new Map<string, NonNullable<PressableProps['onPress']>>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Pressable: (props: PressableProps) => {
      if (props.testID?.startsWith('product-picker-variant-') && props.onPress)
        mockRowPresses.set(props.testID, props.onPress);
      return <actual.Pressable {...props} />;
    },
  };
});

const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const WORKSPACE = {
  userId: ID('1'),
  workspaceId: ID('2'),
  permissions: ['orders.create', 'products.read'] as const,
};
const OTHER_WORKSPACE = { ...WORKSPACE, workspaceId: ID('3') };
const VARIANT: ProductPickerVariant = {
  id: ID('4'),
  productId: ID('5'),
  productName: 'Cotton kurta',
  sku: 'KUR-BL-M',
  label: 'Blue / M',
  currency: 'INR',
  salePriceMinor: 24900,
  taxBasisPoints: 500,
  onHand: 10,
  reserved: 3,
  available: 7,
  version: 2,
};
const EMPTY_VARIANT: ProductPickerVariant = {
  ...VARIANT,
  id: ID('6'),
  productName: 'Linen shirt',
  sku: null,
  label: null,
  onHand: 4,
  reserved: 4,
  available: 0,
};
const OTHER_VARIANT: ProductPickerVariant = {
  ...VARIANT,
  id: ID('7'),
  productName: 'New workspace variant',
};

type RequestRecord = { url: URL; method: string; signal: AbortSignal | null | undefined };
type ResponseFactory = (request: RequestRecord) => Response | Promise<Response>;

/** Records typed transport calls and responds synthetically; nothing is sent to a seller or network. */
function fakeCatalog(respond: ResponseFactory) {
  const requests: RequestRecord[] = [];
  const client = createApiClient('http://api.test', {
    fetch: async (input, init) => {
      const request = {
        url: new URL(String(input)),
        method: init?.method ?? 'GET',
        signal: init?.signal,
      };
      requests.push(request);
      return respond(request);
    },
  });
  return { client, requests };
}

/** An API-shaped catalog page with the actual variant IDs and server cursor. */
function page(items: ProductPickerVariant[], cursor: string | null = null) {
  return Response.json({ items, cursor });
}

/** Resolves a response only when a test explicitly releases it. */
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Wraps the picker in the real typed client provider. */
function picker(
  api: ReturnType<typeof fakeCatalog>,
  props: Partial<ManualOrderProductPickerProps> = {}
): ReactElement {
  return (
    <ApiClientProvider client={api.client}>
      <ManualOrderProductPicker workspace={WORKSPACE} onSelect={jest.fn()} {...props} />
    </ApiClientProvider>
  );
}

/** Waits for and then presses the named visible variant. */
async function selectVariant(variant: ProductPickerVariant) {
  await waitFor(() =>
    expect(screen.getByTestId(`product-picker-variant-${variant.id}`)).toBeOnTheScreen()
  );
  await fireEvent.press(screen.getByTestId(`product-picker-variant-${variant.id}`));
}

/** Captures a row callback while it truly exists; invocation after replacement mimics a delayed native event. */
function retainPress(variant: ProductPickerVariant) {
  const press = mockRowPresses.get(`product-picker-variant-${variant.id}`);
  if (!press) throw new Error('Expected a visible row handler');
  return () => press({} as Parameters<typeof press>[0]);
}

describe('ManualOrderProductPicker', () => {
  beforeEach(() => mockRowPresses.clear());

  it('loads one scoped page, exposes actual stock, and selects only a real available variant', async () => {
    const pending = deferred();
    const api = fakeCatalog(() => pending.promise);
    const onSelect = jest.fn();
    await render(picker(api, { onSelect }));
    expect(screen.getByTestId('product-picker-loading')).toBeOnTheScreen();
    await waitFor(() => expect(api.requests).toHaveLength(1));
    expect(api.requests[0]?.url.pathname).toBe(
      `/api/workspaces/${WORKSPACE.workspaceId}/products/variants`
    );
    expect(api.requests[0]?.url.searchParams.get('limit')).toBe(String(PRODUCT_PICKER_PAGE_SIZE));
    expect(api.requests[0]?.method).toBe('GET');
    await act(async () => pending.resolve(page([VARIANT, EMPTY_VARIANT])));
    await waitFor(() => expect(screen.getByText('7 available')).toBeOnTheScreen());
    expect(screen.getByText('Blue / M')).toBeOnTheScreen();
    expect(screen.getByText('SKU KUR-BL-M')).toBeOnTheScreen();
    expect(screen.getByText(copy.defaultVariant)).toBeOnTheScreen();
    expect(screen.getByText('0 available · Out of stock')).toBeOnTheScreen();
    const unavailable = screen.getByTestId(`product-picker-variant-${EMPTY_VARIANT.id}`);
    expect(unavailable).toBeDisabled();
    await fireEvent.press(unavailable);
    expect(onSelect).not.toHaveBeenCalled();
    await selectVariant(VARIANT);
    expect(onSelect).toHaveBeenCalledWith({ variantId: VARIANT.id, variant: VARIANT });
  });

  it('blocks a retained unavailable-row callback even when invoked directly', async () => {
    const api = fakeCatalog(() => page([EMPTY_VARIANT]));
    const onSelect = jest.fn();
    await render(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Linen shirt')).toBeOnTheScreen());
    const press = retainPress(EMPTY_VARIANT);
    await act(async () => press());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores retained presses after query edits and reuse of the same variant in later pages', async () => {
    const api = fakeCatalog(({ url }) =>
      url.searchParams.has('cursor') ? page([OTHER_VARIANT]) : page([VARIANT], VARIANT.id)
    );
    const onSelect = jest.fn();
    await render(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const initialPress = retainPress(VARIANT);
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), 'cotton');
    await act(async () => initialPress());
    await fireEvent.press(screen.getByText(copy.search));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const firstPagePress = retainPress(VARIANT);
    await act(async () => initialPress());
    await fireEvent.press(screen.getByText(copy.next));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
    await act(async () => firstPagePress());
    const nextPagePress = retainPress(OTHER_VARIANT);
    await fireEvent.press(screen.getByText(copy.first));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await act(async () => {
      initialPress();
      firstPagePress();
      nextPagePress();
    });
    expect(onSelect).not.toHaveBeenCalled();
    await selectVariant(VARIANT);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith({ variantId: VARIANT.id, variant: VARIANT });
  });

  it('ignores retained row callbacks across scope A → B → A, permission loss and unmount', async () => {
    const api = fakeCatalog(() => page([VARIANT]));
    const onSelect = jest.fn();
    const rendered = await render(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const initialPress = retainPress(VARIANT);
    await rendered.rerender(picker(api, { workspace: OTHER_WORKSPACE, onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const otherPress = retainPress(VARIANT);
    await act(async () => initialPress());
    await rendered.rerender(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await act(async () => {
      initialPress();
      otherPress();
    });
    const currentPress = retainPress(VARIANT);
    await rendered.rerender(
      picker(api, { workspace: { ...WORKSPACE, permissions: ['products.read'] }, onSelect })
    );
    await act(async () => currentPress());
    await rendered.rerender(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const lastPress = retainPress(VARIANT);
    await rendered.unmount();
    await act(async () => lastPress());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores retained callbacks when the typed client changes, including when it returns', async () => {
    const api = fakeCatalog(() => page([VARIANT]));
    const otherApi = fakeCatalog(() => page([VARIANT]));
    const onSelect = jest.fn();
    const rendered = await render(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const initialPress = retainPress(VARIANT);
    await rendered.rerender(picker(otherApi, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    const secondPress = retainPress(VARIANT);
    await act(async () => initialPress());
    await rendered.rerender(picker(api, { onSelect }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await act(async () => {
      initialPress();
      secondPress();
    });
    expect(onSelect).not.toHaveBeenCalled();
    await selectVariant(VARIANT);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('searches only on explicit submit, resets the cursor and navigates bounded pages', async () => {
    const api = fakeCatalog(({ url }) => {
      if (url.searchParams.get('q') === 'blue' && url.searchParams.get('cursor'))
        return page([OTHER_VARIANT]);
      if (url.searchParams.get('q') === 'blue') return page([VARIANT], VARIANT.id);
      return page([EMPTY_VARIANT]);
    });
    await render(picker(api));
    await waitFor(() => expect(screen.getByText('Linen shirt')).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), ' blue ');
    expect(screen.queryByText('Linen shirt')).toBeNull();
    expect(screen.getByText(copy.searchPending)).toBeOnTheScreen();
    expect(api.requests).toHaveLength(1);
    await fireEvent.press(screen.getByText(copy.search));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    expect(api.requests[1]?.url.searchParams.get('q')).toBe('blue');
    expect(api.requests[1]?.url.searchParams.get('cursor')).toBeNull();
    await fireEvent.press(screen.getByText(copy.next));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
    expect(api.requests[2]?.url.searchParams.get('cursor')).toBe(VARIANT.id);
    expect(api.requests[2]?.url.searchParams.get('q')).toBe('blue');
    expect(screen.queryByText(copy.next)).toBeNull();
    await fireEvent.press(screen.getByText(copy.first));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    expect(api.requests[3]?.url.searchParams.get('cursor')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), '');
    await fireEvent(screen.getByTestId('product-picker-search-input'), 'submitEditing');
    await waitFor(() => expect(screen.getByText('Linen shirt')).toBeOnTheScreen());
    expect(api.requests[4]?.url.searchParams.get('q')).toBeNull();
  });

  it('rejects an invalid filter without sending it and treats a blank query as the current search', async () => {
    const api = fakeCatalog(() => page([]));
    await render(picker(api));
    await waitFor(() => expect(screen.getByText(copy.empty)).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), 'x\0y');
    expect(screen.getByText(copy.invalidSearch)).toBeOnTheScreen();
    await fireEvent(screen.getByTestId('product-picker-search-input'), 'submitEditing');
    expect(api.requests).toHaveLength(1);
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), 'x'.repeat(201));
    expect(screen.getByText(copy.invalidSearch)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), ' ');
    await waitFor(() => expect(screen.getByText(copy.empty)).toBeOnTheScreen());
    expect(api.requests.at(-1)?.url.searchParams.get('q')).toBeNull();
  });

  it.each([
    { ...WORKSPACE, userId: '' },
    { ...WORKSPACE, workspaceId: '' },
    { ...WORKSPACE, permissions: ['orders.create'] as const },
    { ...WORKSPACE, permissions: ['products.read'] as const },
  ])('never reads for an incomplete or denied scope: %j', async (workspace) => {
    const api = fakeCatalog(() => page([VARIANT]));
    await render(picker(api, { workspace }));
    expect(screen.getByTestId('product-picker-no-access')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it.each([401, 403, 404])(
    'clears rows and requires access refresh after a server %i refusal',
    async (status) => {
      const api = fakeCatalog(({ url }) =>
        url.searchParams.has('cursor')
          ? Response.json({ error: { code: 'forbidden', message: 'Refused' } }, { status })
          : page([VARIANT], VARIANT.id)
      );
      const onAccessLost = jest.fn();
      const onSelect = jest.fn();
      const rendered = await render(picker(api, { onAccessLost, onSelect }));
      await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
      const oldPress = retainPress(VARIANT);
      await fireEvent.press(screen.getByText(copy.next));
      await waitFor(() =>
        expect(screen.getByTestId('product-picker-access-lost')).toBeOnTheScreen()
      );
      expect(screen.queryByText('Cotton kurta')).toBeNull();
      expect(screen.queryByText(copy.retry)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      await rendered.rerender(picker(api, { onAccessLost, onSelect }));
      await act(async () => oldPress());
      expect(onSelect).not.toHaveBeenCalled();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(api.requests).toHaveLength(2);
    }
  );

  it('can show access loss without an optional callback', async () => {
    const api = fakeCatalog(() =>
      Response.json({ error: { code: 'forbidden', message: 'Refused' } }, { status: 403 })
    );
    await render(picker(api));
    await waitFor(() => expect(screen.getByText(copy.accessLost)).toBeOnTheScreen());
  });

  it('aborts a previous scope and ignores a late response, including on permission loss', async () => {
    const pending = deferred();
    const api = fakeCatalog(({ url }) =>
      url.pathname.includes(WORKSPACE.workspaceId) ? pending.promise : page([OTHER_VARIANT])
    );
    const onSelect = jest.fn();
    const rendered = await render(picker(api, { onSelect }));
    await waitFor(() => expect(api.requests).toHaveLength(1));
    await rendered.rerender(picker(api, { workspace: OTHER_WORKSPACE, onSelect }));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
    expect(api.requests[0]?.signal?.aborted).toBe(true);
    await act(async () => pending.resolve(page([VARIANT])));
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    await selectVariant(OTHER_VARIANT);
    expect(onSelect).toHaveBeenCalledWith({ variantId: OTHER_VARIANT.id, variant: OTHER_VARIANT });
    await rendered.rerender(
      picker(api, { workspace: { ...OTHER_WORKSPACE, permissions: ['products.read'] }, onSelect })
    );
    expect(screen.queryByText('New workspace variant')).toBeNull();
    expect(screen.getByTestId('product-picker-no-access')).toBeOnTheScreen();
  });

  it('aborts a superseded search and ignores the late answer', async () => {
    const pending = deferred();
    const api = fakeCatalog(({ url }) =>
      url.searchParams.has('q') ? page([OTHER_VARIANT]) : pending.promise
    );
    await render(picker(api));
    await waitFor(() => expect(api.requests).toHaveLength(1));
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), 'new');
    expect(api.requests[0]?.signal?.aborted).toBe(true);
    await fireEvent.press(screen.getByText(copy.search));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
    await act(async () => pending.resolve(page([VARIANT])));
    expect(screen.queryByText('Cotton kurta')).toBeNull();
  });

  it('does not expose the previous client result when the client is replaced in the same scope', async () => {
    const api = fakeCatalog(() => page([VARIANT]));
    const pending = deferred();
    const nextApi = fakeCatalog(() => pending.promise);
    const rendered = await render(picker(api));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await rendered.rerender(picker(nextApi));
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    expect(screen.getByTestId('product-picker-loading')).toBeOnTheScreen();
    await act(async () => pending.resolve(page([OTHER_VARIANT])));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
  });

  it('requires a fresh response even when a previous client returns and ignores a stale refusal', async () => {
    const latest = deferred();
    const stale = deferred();
    const api = fakeCatalog(() => (api.requests.length === 1 ? page([VARIANT]) : latest.promise));
    const nextApi = fakeCatalog(() => stale.promise);
    const onAccessLost = jest.fn();
    const rendered = await render(picker(api, { onAccessLost }));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await rendered.rerender(picker(nextApi, { onAccessLost }));
    await waitFor(() => expect(nextApi.requests).toHaveLength(1));
    await rendered.rerender(picker(api, { onAccessLost }));
    expect(nextApi.requests[0]?.signal?.aborted).toBe(true);
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    expect(screen.getByTestId('product-picker-loading')).toBeOnTheScreen();
    await act(async () =>
      stale.resolve(
        Response.json({ error: { code: 'forbidden', message: 'Refused' } }, { status: 403 })
      )
    );
    expect(onAccessLost).not.toHaveBeenCalled();
    await act(async () => latest.resolve(page([OTHER_VARIANT])));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
  });

  /** Types and submits a literal search through the visible controls. */
  async function submitSearch(text: string) {
    await fireEvent.changeText(screen.getByTestId('product-picker-search-input'), text);
    await fireEvent.press(screen.getByText(copy.search));
  }

  /** A refusal body shaped like the API's error envelope. */
  function refusal(status: number) {
    return Response.json({ error: { code: 'forbidden', message: 'Refused' } }, { status });
  }

  it.each([401, 403, 404])(
    'retires the whole picker when search A is refused %i after search B succeeded',
    async (status) => {
      const late = deferred();
      const api = fakeCatalog(({ url }) => {
        const q = url.searchParams.get('q');
        return q === 'a' ? late.promise : q === 'b' ? page([OTHER_VARIANT]) : page([VARIANT]);
      });
      const onAccessLost = jest.fn();
      const onSelect = jest.fn();
      await render(picker(api, { onAccessLost, onSelect }));
      await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
      await submitSearch('a');
      await waitFor(() => expect(api.requests).toHaveLength(2));
      await submitSearch('b');
      await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
      const retained = retainPress(OTHER_VARIANT);
      expect(api.requests[1]?.signal?.aborted).toBe(true);
      await act(async () => late.resolve(refusal(status)));
      expect(screen.getByTestId('product-picker-access-lost')).toBeOnTheScreen();
      expect(screen.queryByText('New workspace variant')).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      await act(async () => retained());
      expect(onSelect).not.toHaveBeenCalled();
    }
  );

  it('ignores a late refusal from an old scope or client after a newer visit', async () => {
    const late = deferred();
    const api = fakeCatalog(({ url }) =>
      url.pathname.includes(WORKSPACE.workspaceId) ? late.promise : page([OTHER_VARIANT])
    );
    const onAccessLost = jest.fn();
    const rendered = await render(picker(api, { onAccessLost }));
    await waitFor(() => expect(api.requests).toHaveLength(1));
    await rendered.rerender(picker(api, { workspace: OTHER_WORKSPACE, onAccessLost }));
    await waitFor(() => expect(screen.getByText('New workspace variant')).toBeOnTheScreen());
    await act(async () => late.resolve(refusal(403)));
    expect(onAccessLost).not.toHaveBeenCalled();
    expect(screen.getByText('New workspace variant')).toBeOnTheScreen();
    await rendered.unmount();
  });

  it('clears failed reads, retries the same page and refuses invalid server stock figures', async () => {
    const api = fakeCatalog(() => {
      if (api.requests.length === 1) return page([{ ...VARIANT, available: 999 }]);
      return page([VARIANT]);
    });
    await render(picker(api));
    await waitFor(() => expect(screen.getByText(copy.failed)).toBeOnTheScreen());
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    await fireEvent.press(screen.getByText(copy.retry));
    await waitFor(() => expect(screen.getByText('7 available')).toBeOnTheScreen());
    expect(api.requests[0]?.url.href).toBe(api.requests[1]?.url.href);
  });

  it.each([
    { items: Array.from({ length: PRODUCT_PICKER_PAGE_SIZE + 1 }, () => VARIANT), cursor: null },
    { items: [], cursor: VARIANT.id },
    { items: [VARIANT], cursor: EMPTY_VARIANT.id },
  ])(
    'refuses an unbounded page or invalid cursor instead of showing results',
    async ({ items, cursor }) => {
      const api = fakeCatalog(() => page(items, cursor));
      await render(picker(api));
      await waitFor(() => expect(screen.getByText(copy.failed)).toBeOnTheScreen());
      expect(screen.queryByText('Cotton kurta')).toBeNull();
    }
  );

  it('rejects a non-advancing next-page cursor', async () => {
    const api = fakeCatalog(() => page([VARIANT], VARIANT.id));
    await render(picker(api));
    await waitFor(() => expect(screen.getByText('Cotton kurta')).toBeOnTheScreen());
    await fireEvent.press(screen.getByText(copy.next));
    await waitFor(() => expect(screen.getByText(copy.failed)).toBeOnTheScreen());
    expect(screen.queryByText('Cotton kurta')).toBeNull();
  });
});
