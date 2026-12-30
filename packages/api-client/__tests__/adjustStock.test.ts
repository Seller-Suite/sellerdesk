import { IDEMPOTENCY_KEY_HEADER, type AdjustStockInput } from '@repo/contracts';

import { adjustStock, ApiError, createApiClient } from '../src';

const scope = {
  workspaceId: '264442ff-4708-4ce5-84f6-999c19cc06d8',
  variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
};
const key = 'TEST-ONLY-stock-key';
const input: AdjustStockInput = { quantity: -5, reason: 'Stocktake correction' };
const createdAt = '2026-12-30T00:00:00.000Z';
const result = {
  adjustment: {
    id: '27c192dc-2546-4504-a680-8773a763bfd4',
    variantId: scope.variantId,
    ...input,
    createdAt,
  },
  variant: {
    id: scope.variantId,
    productId: '276f26f0-e51a-4412-933e-d2af547ed224',
    sku: 'TEST-ONLY-SKU',
    label: null,
    status: 'active',
    stock: { onHand: 15, reserved: 4, available: 11 },
    version: 2,
    updatedAt: createdAt,
  },
};

/** Creates a synthetic one-response HTTP transport, without contacting an external service. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { fetchMock, client: createApiClient('http://api.test', { fetch: fetchMock }) };
}

describe('adjustStock', () => {
  it('posts exactly the canonical adjustment using its explicit key, abort signal and no-store', async () => {
    const { client, fetchMock } = setup(Response.json(result, { status: 201 }));
    const signal = new AbortController().signal;
    await expect(
      adjustStock(
        client,
        scope,
        { ...input, reason: '  Stocktake correction  ' },
        { idempotencyKey: key, signal }
      )
    ).resolves.toEqual({ ...result, replayed: false });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${scope.workspaceId}/products/variants/${scope.variantId}/stock-adjustments`
    );
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(key);
    expect(JSON.parse(String(init?.body))).toEqual(input);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns current stock on a 200 replay, including later changes, without computing a new balance', async () => {
    const later = {
      ...result,
      variant: { ...result.variant, stock: { onHand: 12, reserved: 8, available: 4 }, version: 5 },
    };
    const { client, fetchMock } = setup(Response.json(later, { status: 200 }));
    await expect(
      adjustStock(client, { ...scope, variantId: scope.variantId.toUpperCase() }, input, {
        idempotencyKey: key,
      })
    ).resolves.toEqual({ ...later, replayed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404, 409, 422, 429, 503, 500, 202])(
    'does not retry HTTP %i or reinterpret success',
    async (status) => {
      const { client, fetchMock } = setup(
        Response.json(
          { error: { code: 'service_unavailable', message: 'TEST-ONLY error' } },
          { status }
        )
      );
      await expect(
        adjustStock(client, scope, input, { idempotencyKey: key })
      ).rejects.toBeInstanceOf(ApiError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('does not retry a connection failure or aborted request; the caller retains the same key', async () => {
    const { client, fetchMock } = setup(Response.json(result, { status: 201 }));
    const abort = new DOMException('aborted', 'AbortError');
    fetchMock
      .mockRejectedValueOnce(new TypeError('TEST-ONLY network unavailable'))
      .mockRejectedValueOnce(abort);
    await expect(adjustStock(client, scope, input, { idempotencyKey: key })).rejects.toThrow(
      'TEST-ONLY network unavailable'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const controller = new AbortController();
    controller.abort();
    await expect(
      adjustStock(client, scope, input, { idempotencyKey: key, signal: controller.signal })
    ).rejects.toBe(abort);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(
      key
    );
    expect(fetchMock.mock.calls[1]?.[1]?.signal).toBe(controller.signal);
  });

  it.each([
    {
      ...result,
      adjustment: { ...result.adjustment, variantId: result.variant.productId },
      variant: { ...result.variant, id: result.variant.productId },
    },
    { ...result, adjustment: { ...result.adjustment, quantity: 7 } },
    { ...result, adjustment: { ...result.adjustment, reason: 'Other adjustment' } },
    { ...result, adjustment: { ...result.adjustment, memberId: result.variant.productId } },
    { ...result, variant: { ...result.variant, stock: { onHand: 15, reserved: 4, available: 5 } } },
    { ...result, variant: { ...result.variant, purchasePriceMinor: 123 } },
  ])(
    'rejects malformed, mismatched or sensitive success payload %# without retry',
    async (value) => {
      const { client, fetchMock } = setup(Response.json(value, { status: 201 }));
      await expect(adjustStock(client, scope, input, { idempotencyKey: key })).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('does not retry an unreadable success payload', async () => {
    const { client, fetchMock } = setup(new Response('not JSON', { status: 201 }));
    await expect(adjustStock(client, scope, input, { idempotencyKey: key })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid drafts, scope and keys before touching transport', async () => {
    const { client, fetchMock } = setup(Response.json(result, { status: 201 }));
    for (const draft of [
      { ...input, quantity: 0 },
      { ...input, reason: 'test@example.test' },
      { ...input, reason: '' },
      { ...input, memberId: scope.workspaceId },
    ])
      await expect(adjustStock(client, scope, draft, { idempotencyKey: key })).rejects.toThrow();
    await expect(
      adjustStock(client, { ...scope, variantId: 'not a UUID' }, input, { idempotencyKey: key })
    ).rejects.toThrow();
    for (const invalid of ['', 'with space', 'k'.repeat(129), undefined as unknown as string]) {
      await expect(
        adjustStock(client, scope, input, { idempotencyKey: invalid })
      ).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
