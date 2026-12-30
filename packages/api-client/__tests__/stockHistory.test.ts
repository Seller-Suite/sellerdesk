import { STOCK_HISTORY_MAX_LIMIT } from '@repo/contracts';

import { ApiError, createApiClient, getStockHistory } from '../src';

const WORKSPACE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VARIANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRODUCT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MOVEMENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TOKEN = 'abc_DEF-123';

const item = {
  id: MOVEMENT_ID,
  kind: 'adjustment',
  source: 'manual_adjustment',
  occurredAt: '2026-01-01T00:00:00.000Z',
  variant: {
    id: VARIANT_ID,
    productId: PRODUCT_ID,
    productName: 'Kurta',
    variantLabel: null,
    sku: null,
  },
  onHandDelta: 20,
  reservedDelta: 0,
  availableDelta: 20,
  availableBefore: null,
  availableAfter: null,
  order: null,
  actor: null,
  note: null,
};
const page = {
  items: [item],
  nextCursor: TOKEN,
  access: { order: false, actor: false, note: false },
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getStockHistory', () => {
  it('reads only this workspace, sends the bounded filters, abort signal and no-store, and validates the page', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const controller = new AbortController();
    await expect(
      getStockHistory(
        client,
        WORKSPACE_ID,
        {
          limit: 10,
          cursor: TOKEN,
          productId: PRODUCT_ID.toUpperCase(),
          variantId: VARIANT_ID,
          from: '2026-01-01T00:00:00.000Z',
          to: '2026-02-01T00:00:00.000Z',
        },
        { signal: controller.signal }
      )
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/inventory/stock-movements`);
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      limit: '10',
      cursor: TOKEN,
      productId: PRODUCT_ID,
      variantId: VARIANT_ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z',
    });
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends only the default page size when no filter is given', async () => {
    const { client, fetchMock } = createClient(
      Response.json({ ...page, items: [], nextCursor: null })
    );
    await expect(getStockHistory(client, WORKSPACE_ID)).resolves.toMatchObject({ items: [] });
    expect([...new URL(String(fetchMock.mock.calls[0]![0])).searchParams.keys()]).toEqual([
      'limit',
    ]);
  });

  it('keeps unknown optional fields as null and never invents a balance', async () => {
    const { client } = createClient(Response.json(page));
    const result = await getStockHistory(client, WORKSPACE_ID);
    expect(result.items[0]).toMatchObject({
      availableBefore: null,
      availableAfter: null,
      order: null,
      actor: null,
      note: null,
    });
    const { client: invented } = createClient(
      Response.json({ ...page, items: [{ ...item, availableBefore: 5 }] })
    );
    await expect(getStockHistory(invented, WORKSPACE_ID)).rejects.toThrow();
  });

  const visibleItem = {
    ...item,
    order: { id: MOVEMENT_ID, orderNumber: 'TEST-1' },
    actor: { memberId: MOVEMENT_ID, displayName: 'Test member' },
    note: 'Test note',
  };

  it('accepts permitted populated fields alongside null fields', async () => {
    const permittedPage = {
      ...page,
      items: [item, visibleItem],
      access: { order: true, actor: true, note: true },
    };
    const { client } = createClient(Response.json(permittedPage));
    await expect(getStockHistory(client, WORKSPACE_ID)).resolves.toEqual(permittedPage);
  });

  it.each(['order', 'actor', 'note'] as const)(
    'rejects a page with restricted %s populated',
    async (field) => {
      const { client } = createClient(
        Response.json({
          ...page,
          items: [item, visibleItem],
          access: { order: true, actor: true, note: true, [field]: false },
        })
      );
      await expect(getStockHistory(client, WORKSPACE_ID)).rejects.toThrow(
        'The response contains fields not allowed by its access flags.'
      );
    }
  );

  it('refuses an invalid query before any request is made', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const bad = [
      { limit: 0 },
      { limit: STOCK_HISTORY_MAX_LIMIT + 1 },
      { productId: 'nope' },
      { cursor: 'has space' },
      { from: '2026-02-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' },
      { from: '2026-01-01T00:00:00.1234Z' },
      { from: '0000-01-01T00:00:00Z' },
      { to: '0000-02-29T00:00:00.000Z' },
      { workspaceId: WORKSPACE_ID },
    ];
    for (const filters of bad) {
      await expect(getStockHistory(client, WORKSPACE_ID, filters as never)).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
    [422, 'validation_failed'],
  ])('throws an ApiError carrying the %s answer', async (status, code) => {
    const { client } = createClient(
      Response.json({ error: { code, message: 'Refused.' } }, { status })
    );
    await expect(getStockHistory(client, WORKSPACE_ID)).rejects.toMatchObject({
      status,
      code,
    });
    await expect(getStockHistory(client, WORKSPACE_ID)).rejects.toBeInstanceOf(ApiError);
  });

  it('treats an unparseable failure body as an unknown error', async () => {
    const { client } = createClient(new Response('<html>', { status: 502 }));
    await expect(getStockHistory(client, WORKSPACE_ID)).rejects.toMatchObject({
      status: 502,
      code: 'unknown_error',
    });
  });

  it('rejects a success body with extra private fields or an out-of-contract shape', async () => {
    const extra = createClient(Response.json({ ...page, items: [{ ...item, memberEmail: 'x' }] }));
    await expect(getStockHistory(extra.client, WORKSPACE_ID)).rejects.toThrow();
    const wrong = createClient(Response.json({ items: 'nope' }));
    await expect(getStockHistory(wrong.client, WORKSPACE_ID)).rejects.toThrow();
  });

  it('passes the abort through to the transport', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted')));
        })
    );
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    const pending = getStockHistory(client, WORKSPACE_ID, {}, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow('Aborted');
  });
});
