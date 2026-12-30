import {
  createProductInputSchema,
  IDEMPOTENCY_KEY_HEADER,
  PRODUCT_VARIANTS_MAX,
} from '@repo/contracts';

import {
  createApiClient,
  ApiError,
  createProduct,
  isIdempotencyConflictError,
  isSkuConflictError,
  type CreateProductInput,
} from '../src';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const PRODUCT_ID = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const FIRST_VARIANT_ID = '6b2c3d4e-5f6a-4b7c-8d8e-0f1a2b3c4d5e';
const SECOND_VARIANT_ID = '7c3d4e5f-6a7b-4c8d-9e9f-1a2b3c4d5e6f';
const OPTION_NAME_ID = '8d4e5f6a-7b8c-4d9e-8fa0-2b3c4d5e6f70';
const OPTION_VALUE_ID = '9e5f6a7b-8c9d-4eaf-9ab1-3c4d5e6f7081';
const SECOND_VALUE_ID = '9e5f6a7b-8c9d-4eaf-9ab1-3c4d5e6f7082';
const TIMESTAMP = '2026-12-30T10:00:00.000Z';
const KEY = 'TEST-ONLY-product-key';
const UNEXPECTED_MESSAGE = 'Unexpected product response.';
const ZERO_STOCK = { onHand: 0, reserved: 0, available: 0 };

type FetchMock = jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

const input: CreateProductInput = {
  name: '  TEST-ONLY Kurta  ',
  description: 'TEST-ONLY synthetic description',
  category: 'TEST-ONLY apparel',
  variants: [
    {
      label: 'Small',
      sku: 'TEST-ONLY-SKU-S',
      regularPriceMinor: 100000,
      discount: { kind: 'percent', basisPoints: 1000 },
      options: [{ name: 'Size', value: 'S' }],
      purchasePriceMinor: 40000,
      taxBasisPoints: 500,
    },
    {
      label: 'Large',
      sku: 'TEST-ONLY-SKU-L',
      salePriceMinor: 120000,
      options: [{ name: 'Size', value: 'L' }],
    },
  ],
};

/** The product the API publishes after the create above: server-owned ids, stock and effective prices. */
function publicProduct() {
  return {
    id: PRODUCT_ID,
    name: 'TEST-ONLY Kurta',
    description: 'TEST-ONLY synthetic description',
    category: 'TEST-ONLY apparel',
    status: 'active',
    currency: 'INR',
    version: 1,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    variants: [
      {
        id: FIRST_VARIANT_ID,
        productId: PRODUCT_ID,
        sku: 'TEST-ONLY-SKU-S',
        label: 'Small',
        salePriceMinor: 90000,
        details: {
          regularPriceMinor: 100000,
          discount: { kind: 'percent', basisPoints: 1000 },
          options: [{ nameId: OPTION_NAME_ID, valueId: OPTION_VALUE_ID, name: 'Size', value: 'S' }],
        },
        taxBasisPoints: 500,
        status: 'active',
        stock: { ...ZERO_STOCK },
        version: 1,
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
      },
      {
        id: SECOND_VARIANT_ID,
        productId: PRODUCT_ID,
        sku: 'TEST-ONLY-SKU-L',
        label: 'Large',
        salePriceMinor: 120000,
        details: {
          regularPriceMinor: 120000,
          discount: null,
          options: [{ nameId: OPTION_NAME_ID, valueId: SECOND_VALUE_ID, name: 'Size', value: 'L' }],
        },
        taxBasisPoints: 0,
        status: 'active',
        stock: { ...ZERO_STOCK },
        version: 1,
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
      },
    ],
  };
}

type PublicProductFixture = ReturnType<typeof publicProduct>;

/** Overrides some fields of one variant's price details, keeping the rest of the published details. */
function replaceDetails(
  product: PublicProductFixture,
  variantIndex: number,
  changes: Record<string, unknown>
) {
  const variant = product.variants[variantIndex]!;
  Object.assign(variant, {
    details: { ...('details' in variant ? variant.details : {}), ...changes },
  });
}

/** Builds the response body after letting a case change one thing about the published product. */
function bodyWith(change: (product: PublicProductFixture) => unknown): unknown {
  const product = publicProduct();
  return change(product) ?? { product };
}

/** Builds the actual typed transport around a synthetic, disposable fetch. */
function setup(fetchMock: FetchMock) {
  return createApiClient('http://api.test', { fetch: fetchMock });
}

/** Returns a mock fetch which answers every call with the same response. */
function responseFetch(response: () => Response): FetchMock {
  return jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response());
}

/** Treats a deliberately wrong value as the typed input so the runtime guard is what rejects it. */
function untyped(value: unknown): CreateProductInput {
  return value as CreateProductInput;
}

/** The error envelope the API sends for a refused request. */
function errorResponse(status: number, code: string, extra: Record<string, unknown> = {}) {
  return () =>
    Response.json({ error: { code, message: 'TEST-ONLY refusal', ...extra } }, { status });
}

/** Runs the create and returns the error it rejects with. */
async function rejection(fetchMock: FetchMock, requestInput: CreateProductInput = input) {
  try {
    await createProduct(setup(fetchMock), WORKSPACE_ID, requestInput, { idempotencyKey: KEY });
  } catch (error) {
    return error;
  }
  throw new Error('TEST-ONLY expected the create to reject');
}

describe('createProduct', () => {
  it('posts only the given body to the gated route with the key, abort signal and no-store', async () => {
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    const signal = new AbortController().signal;
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: KEY, signal })
    ).resolves.toEqual({ product: publicProduct(), replayed: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://api.test/api/workspaces/${WORKSPACE_ID}/products`);
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(KEY);
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it('never sends stock or an effective price of its own', async () => {
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    await createProduct(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: KEY });
    const body = String(fetchMock.mock.calls[0]![1]?.body);
    for (const field of ['stock', 'onHand', 'status', 'currency', 'workspaceId', 'quantity']) {
      expect(body).not.toContain(`"${field}"`);
    }
  });

  it('accepts a product with minimal text fields and a variant without details', async () => {
    const minimal: CreateProductInput = {
      name: 'TEST-ONLY Mug',
      variants: [{ salePriceMinor: 0 }],
    };
    const body = bodyWith((product) => {
      const { details: _details, ...variant } = product.variants[1]!;
      return {
        product: {
          ...product,
          name: minimal.name,
          description: null,
          category: null,
          variants: [{ ...variant, sku: null, label: null, salePriceMinor: 0 }],
        },
      };
    });
    const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, minimal, { idempotencyKey: KEY })
    ).resolves.toMatchObject({ replayed: false, product: { description: null, category: null } });
  });

  it('marks a 200 as a replay and returns the existing product the server reports', async () => {
    const existing = {
      ...publicProduct(),
      name: 'TEST-ONLY renamed after create',
      version: 2,
      status: 'archived',
    };
    existing.variants[0]!.stock = { onHand: 8, reserved: 3, available: 5 };
    existing.variants[0]!.status = 'archived';
    const fetchMock = responseFetch(() => Response.json({ product: existing }, { status: 200 }));
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).resolves.toEqual({ product: existing, replayed: true });
  });

  it('does not retry a transport failure and reuses the supplied key when the caller retries', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockRejectedValueOnce(new Error('TEST-ONLY connection lost'))
      .mockResolvedValueOnce(Response.json({ product: publicProduct() }, { status: 200 }));
    const client = setup(fetchMock);
    await expect(
      createProduct(client, WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).rejects.toThrow('TEST-ONLY connection lost');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(
      createProduct(client, WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).resolves.toMatchObject({ replayed: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(KEY);
      expect(JSON.parse(String(init?.body))).toEqual(input);
    }
  });

  it('passes the abort signal through and does not retry an aborted request', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      async (_url, init) => {
        controller.abort();
        if (init?.signal?.aborted) {
          throw new DOMException('TEST-ONLY aborted', 'AbortError');
        }
        return Response.json({ product: publicProduct() }, { status: 201 });
      }
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, {
        idempotencyKey: KEY,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves abort while reading a successful response body without retrying', async () => {
    const controller = new AbortController();
    const response = Response.json({ product: publicProduct() }, { status: 201 });
    jest.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      throw new Error('Body read interrupted');
    });
    const fetchMock = responseFetch(() => response);
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, {
        idempotencyKey: KEY,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves a body AbortError even without an explicit caller signal', async () => {
    const response = Response.json({ product: publicProduct() }, { status: 200 });
    const error = new Error('Aborted');
    error.name = 'AbortError';
    jest.spyOn(response, 'json').mockRejectedValue(error);
    const fetchMock = responseFetch(() => response);
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a duplicate SKU as a typed 409 and keeps its field details', async () => {
    const fetchMock = responseFetch(
      errorResponse(409, 'sku_conflict', { fields: { 'variants.0.sku': 'TEST-ONLY taken' } })
    );
    const error = await rejection(fetchMock);
    expect(error).toBeInstanceOf(ApiError);
    expect(isSkuConflictError(error)).toBe(true);
    expect(isIdempotencyConflictError(error)).toBe(false);
    expect(error).toMatchObject({
      status: 409,
      code: 'sku_conflict',
      fields: { 'variants.0.sku': 'TEST-ONLY taken' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a key reused for a different product as a typed 409', async () => {
    const fetchMock = responseFetch(errorResponse(409, 'idempotency_conflict'));
    const error = await rejection(fetchMock);
    expect(isIdempotencyConflictError(error)).toBe(true);
    expect(isSkuConflictError(error)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies only a 409 with the exact code as a conflict', () => {
    expect(isSkuConflictError(new ApiError(422, 'sku_conflict', 'TEST-ONLY'))).toBe(false);
    expect(isSkuConflictError(new ApiError(409, 'stock_conflict', 'TEST-ONLY'))).toBe(false);
    expect(isIdempotencyConflictError(new ApiError(500, 'idempotency_conflict', 'TEST-ONLY'))).toBe(
      false
    );
    expect(isIdempotencyConflictError(new Error('sku_conflict'))).toBe(false);
    expect(isSkuConflictError(null)).toBe(false);
    expect(isIdempotencyConflictError('idempotency_conflict')).toBe(false);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [422, 'validation_failed'],
    [503, 'service_unavailable'],
    [500, 'internal_error'],
  ])('preserves the server envelope for %s without retrying', async (status, code) => {
    const fetchMock = responseFetch(errorResponse(status, code));
    await expect(rejection(fetchMock)).resolves.toMatchObject({
      status,
      code,
      message: 'TEST-ONLY refusal',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not echo a failure body that is outside the error envelope', async () => {
    const leaky = () =>
      new Response('TEST-ONLY secret stack trace at db.internal', {
        status: 500,
        headers: { 'content-type': 'text/html' },
      });
    const error = await rejection(responseFetch(leaky));
    expect(error).toMatchObject({ status: 500, code: 'unknown_error', message: 'Request failed' });
    expect(String((error as Error).message)).not.toContain('secret');
  });

  it('rejects an unexpected success status without echoing the body', async () => {
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct(), note: 'TEST-ONLY leak' }, { status: 202 })
    );
    const error = await rejection(fetchMock);
    expect(error).toMatchObject({
      status: 202,
      code: 'unknown_error',
      message: UNEXPECTED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a success that is not JSON', async () => {
    const fetchMock = responseFetch(() => new Response('TEST-ONLY not json', { status: 201 }));
    await expect(rejection(fetchMock)).resolves.toMatchObject({
      status: 201,
      code: 'unknown_error',
      message: UNEXPECTED_MESSAGE,
    });
  });

  const malformedBodies: [string, unknown][] = [
    ['null body', null],
    ['array body', []],
    ['missing product', {}],
    ['extra envelope key', bodyWith((product) => ({ product, internal: 'TEST-ONLY' }))],
    ['product not an object', { product: 'TEST-ONLY' }],
    ['product array', { product: [] }],
    [
      'private product key',
      bodyWith((product) => ({ product: { ...product, workspaceId: 'TEST-ONLY' } })),
    ],
    [
      'missing product key',
      bodyWith((product) => ({ product: { ...product, currency: undefined } })),
    ],
    ['bad product id', bodyWith((product) => ({ product: { ...product, id: 'not-a-uuid' } }))],
    ['empty name', bodyWith((product) => ({ product: { ...product, name: '  ' } }))],
    ['overlong name', bodyWith((product) => ({ product: { ...product, name: 'x'.repeat(201) } }))],
    ['numeric description', bodyWith((product) => ({ product: { ...product, description: 1 } }))],
    ['numeric category', bodyWith((product) => ({ product: { ...product, category: 1 } }))],
    ['unknown status', bodyWith((product) => ({ product: { ...product, status: 'deleted' } }))],
    ['numeric currency', bodyWith((product) => ({ product: { ...product, currency: 356 } }))],
    ['lowercase currency', bodyWith((product) => ({ product: { ...product, currency: 'inr' } }))],
    ['zero version', bodyWith((product) => ({ product: { ...product, version: 0 } }))],
    ['fractional version', bodyWith((product) => ({ product: { ...product, version: 1.5 } }))],
    [
      'bad created date',
      bodyWith((product) => ({ product: { ...product, createdAt: 'yesterday' } })),
    ],
    [
      'non-ISO parseable date',
      bodyWith((product) => ({ product: { ...product, updatedAt: '2026-12-30' } })),
    ],
    [
      'mismatched parent id',
      bodyWith((product) => {
        product.variants[1]!.productId = WORKSPACE_ID;
      }),
    ],
    [
      'duplicate variant id',
      bodyWith((product) => {
        product.variants[1]!.id = product.variants[0]!.id;
      }),
    ],
    ['numeric updated date', bodyWith((product) => ({ product: { ...product, updatedAt: 5 } }))],
    ['variants not an array', bodyWith((product) => ({ product: { ...product, variants: {} } }))],
    ['no variants', bodyWith((product) => ({ product: { ...product, variants: [] } }))],
    ['variant not an object', bodyWith((product) => ({ product: { ...product, variants: [1] } }))],
    [
      'private variant key',
      bodyWith((product) => {
        product.variants[0] = { ...product.variants[0]!, purchasePriceMinor: 40000 } as never;
      }),
    ],
    [
      'missing variant key',
      bodyWith((product) => {
        product.variants[1] = { ...product.variants[1]!, version: undefined } as never;
      }),
    ],
    [
      'bad variant id',
      bodyWith((product) => {
        product.variants[1]!.id = 'nope';
      }),
    ],
    [
      'bad variant product id',
      bodyWith((product) => {
        product.variants[1]!.productId = 'nope';
      }),
    ],
    [
      'numeric sku',
      bodyWith((product) => {
        product.variants[1]!.sku = 5 as never;
      }),
    ],
    [
      'overlong label',
      bodyWith((product) => {
        product.variants[1]!.label = 'x'.repeat(201);
      }),
    ],
    [
      'negative price',
      bodyWith((product) => {
        product.variants[1]!.salePriceMinor = -1;
      }),
    ],
    [
      'tax above the bound',
      bodyWith((product) => {
        product.variants[1]!.taxBasisPoints = 10001;
      }),
    ],
    [
      'unknown variant status',
      bodyWith((product) => {
        product.variants[1]!.status = 'draft';
      }),
    ],
    [
      'zero variant version',
      bodyWith((product) => {
        product.variants[1]!.version = 0;
      }),
    ],
    [
      'bad variant dates',
      bodyWith((product) => {
        product.variants[1]!.createdAt = 'soon';
      }),
    ],
    [
      'bad variant updated date',
      bodyWith((product) => {
        product.variants[1]!.updatedAt = 'later';
      }),
    ],
    [
      'stock not an object',
      bodyWith((product) => {
        product.variants[1]!.stock = 3 as never;
      }),
    ],
    [
      'stock with extra key',
      bodyWith((product) => {
        product.variants[1]!.stock = { ...ZERO_STOCK, incoming: 1 } as never;
      }),
    ],
    [
      'stock with a fractional count',
      bodyWith((product) => {
        product.variants[1]!.stock = { onHand: 1.5, reserved: 0, available: 1.5 };
      }),
    ],
    [
      'stock with a bad reserved count',
      bodyWith((product) => {
        product.variants[1]!.stock = { onHand: 1, reserved: -1, available: 2 };
      }),
    ],
    [
      'stock with a bad available count',
      bodyWith((product) => {
        product.variants[1]!.stock = { onHand: 1, reserved: 0, available: -1 };
      }),
    ],
    [
      'stock reserved above on hand',
      bodyWith((product) => {
        product.variants[1]!.stock = { onHand: 1, reserved: 2, available: 0 };
      }),
    ],
    [
      'stock available that does not add up',
      bodyWith((product) => {
        product.variants[1]!.stock = { onHand: 5, reserved: 1, available: 5 };
      }),
    ],
    [
      'details that are not a record',
      bodyWith((product) => {
        (product.variants[1] as Record<string, unknown>).details = 'TEST-ONLY';
      }),
    ],
    [
      'details that disagree with the price',
      bodyWith((product) => {
        product.variants[0]!.salePriceMinor = 95000;
      }),
    ],
    [
      'details with a discount above the price',
      bodyWith((product) => {
        replaceDetails(product, 0, { discount: { kind: 'flat', amountMinor: 100001 } });
      }),
    ],
    [
      'details with a private key',
      bodyWith((product) => {
        replaceDetails(product, 0, { costMinor: 1 });
      }),
    ],
  ];

  it.each(malformedBodies)('rejects a published product with %s', async (_name, body) => {
    const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
    const error = await rejection(fetchMock);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 201,
      code: 'unknown_error',
      message: UNEXPECTED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts matching flat and null discounts against the normalized input', async () => {
    const flatInput: CreateProductInput = {
      ...input,
      variants: [
        { ...input.variants[0]!, discount: { kind: 'flat', amountMinor: 1000 } },
        { ...input.variants[1]!, salePriceMinor: 70000 },
      ],
    };
    const body = bodyWith((product) => {
      product.variants[0]!.salePriceMinor = 99000;
      replaceDetails(product, 0, { discount: { kind: 'flat', amountMinor: 1000 } });
      product.variants[1]!.salePriceMinor = 70000;
      replaceDetails(product, 1, { regularPriceMinor: 70000, discount: null });
    });
    const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, flatInput, { idempotencyKey: KEY })
    ).resolves.toMatchObject({ replayed: false });
  });

  it('matches normalized dictionary labels, without imposing request order on stored option IDs', async () => {
    const withTwoOptions: CreateProductInput = {
      ...input,
      variants: input.variants.map((variant) => ({
        ...variant,
        options: [...variant.options!, { name: 'Color', value: 'Blue' }],
      })),
    };
    const body = bodyWith((product) => {
      for (const variant of product.variants) {
        variant.details.options = [
          {
            nameId: '6a4e5f6a-7b8c-4d9e-8fa0-2b3c4d5e6f70',
            valueId: '7a5f6a7b-8c9d-4eaf-9ab1-3c4d5e6f7081',
            name: 'COLOR',
            value: 'blue',
          },
          ...variant.details.options.map((option) => ({
            ...option,
            name: 'SIZE',
            value: option.value.toLowerCase(),
          })),
        ];
      }
    });
    const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, withTwoOptions, { idempotencyKey: KEY })
    ).resolves.toMatchObject({ replayed: false });
  });

  const wrongFreshResponses: [string, unknown][] = [
    [
      'another name',
      bodyWith((p) => {
        p.name = 'TEST-ONLY other product';
      }),
    ],
    [
      'another description',
      bodyWith((p) => {
        p.description = 'TEST-ONLY other description';
      }),
    ],
    [
      'another category',
      bodyWith((p) => {
        p.category = 'TEST-ONLY other category';
      }),
    ],
    [
      'an archived product',
      bodyWith((p) => {
        p.status = 'archived';
      }),
    ],
    [
      'a later product version',
      bodyWith((p) => {
        p.version = 2;
      }),
    ],
    [
      'unsupported currency',
      bodyWith((p) => {
        p.currency = 'USD';
      }),
    ],
    [
      'missing variant',
      bodyWith((p) => {
        p.variants.pop();
      }),
    ],
    [
      'reordered variants',
      bodyWith((p) => {
        p.variants.reverse();
      }),
    ],
    [
      'another SKU',
      bodyWith((p) => {
        p.variants[0]!.sku = 'TEST-ONLY-other-sku';
      }),
    ],
    [
      'another label',
      bodyWith((p) => {
        p.variants[0]!.label = 'Other';
      }),
    ],
    [
      'different effective price',
      bodyWith((p) => {
        p.variants[0]!.salePriceMinor = 95000;
        replaceDetails(p, 0, { discount: { kind: 'percent', basisPoints: 500 } });
      }),
    ],
    [
      'different tax',
      bodyWith((p) => {
        p.variants[0]!.taxBasisPoints = 125;
      }),
    ],
    [
      'archived variant',
      bodyWith((p) => {
        p.variants[0]!.status = 'archived';
      }),
    ],
    [
      'later variant version',
      bodyWith((p) => {
        p.variants[0]!.version = 2;
      }),
    ],
    [
      'nonzero stock',
      bodyWith((p) => {
        p.variants[0]!.stock = { onHand: 7, reserved: 2, available: 5 };
      }),
    ],
    [
      'missing required details',
      bodyWith((p) => {
        const { details: _details, ...variant } = p.variants[0]!;
        return { product: { ...p, variants: [variant, p.variants[1]!] } };
      }),
    ],
    [
      'wrong regular price with matching effective price',
      bodyWith((p) => {
        replaceDetails(p, 0, { regularPriceMinor: 90000, discount: null });
      }),
    ],
    [
      'wrong discount with matching effective price',
      bodyWith((p) => {
        replaceDetails(p, 0, { discount: { kind: 'flat', amountMinor: 10000 } });
      }),
    ],
    [
      'wrong normalized option',
      bodyWith((p) => {
        replaceDetails(p, 0, { options: [{ ...p.variants[0]!.details.options[0]!, value: 'XL' }] });
      }),
    ],
  ];
  it.each(wrongFreshResponses)(
    'treats a structurally valid but inconsistent 201 (%s) as unknown outcome',
    async (_name, body) => {
      const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
      await expect(rejection(fetchMock)).resolves.toMatchObject({
        status: 201,
        code: 'unknown_error',
        message: UNEXPECTED_MESSAGE,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('refuses unrequested details on a legacy simple variant but its replay can contain later details', async () => {
    const simple: CreateProductInput = {
      name: 'TEST-ONLY simple',
      variants: [{ salePriceMinor: 1 }],
    };
    const body = bodyWith((p) => ({
      product: {
        ...p,
        name: simple.name,
        description: null,
        category: null,
        variants: [
          {
            ...p.variants[0]!,
            sku: null,
            label: null,
            salePriceMinor: 1,
            taxBasisPoints: 0,
            details: { regularPriceMinor: 1, discount: null, options: [] },
          },
        ],
      },
    }));
    const fetchMock = responseFetch(() => Response.json(body, { status: 201 }));
    await expect(rejection(fetchMock, simple)).resolves.toMatchObject({
      status: 201,
      code: 'unknown_error',
    });
    const replay = responseFetch(() => Response.json(body, { status: 200 }));
    await expect(
      createProduct(setup(replay), WORKSPACE_ID, simple, { idempotencyKey: KEY })
    ).resolves.toMatchObject({ replayed: true });
  });

  it.each(['', 'not-a-uuid', '../workspaces'])(
    'refuses invalid workspace %j before transport',
    async (workspaceId) => {
      const fetchMock = responseFetch(() =>
        Response.json({ product: publicProduct() }, { status: 201 })
      );
      await expect(
        createProduct(setup(fetchMock), workspaceId, input, { idempotencyKey: KEY })
      ).rejects.toThrow('A valid product workspace id is required.');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('does not send an invalid serialized body even when the original fields passed validation', async () => {
    const draft = { ...input };
    Object.defineProperty(draft, 'toJSON', { value: () => ({ ...input, stock: 1 }) });
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, draft, { idempotencyKey: KEY })
    ).rejects.toThrow('Check the product details.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a serialized valid body that silently changes the typed draft', async () => {
    const draft: CreateProductInput = { ...input };
    Object.defineProperty(draft, 'toJSON', {
      value: () => ({ ...input, name: 'TEST-ONLY changed by serialization' }),
    });
    const fetchMock = responseFetch(() =>
      Response.json(
        { product: { ...publicProduct(), name: 'TEST-ONLY changed by serialization' } },
        { status: 201 }
      )
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, draft, { idempotencyKey: KEY })
    ).rejects.toThrow('Check the product details.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a serialization failure before transport', async () => {
    const draft = { ...input };
    Object.defineProperty(draft, 'toJSON', {
      value: () => {
        throw new Error('TEST-ONLY serialization failure');
      },
    });
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, draft, { idempotencyKey: KEY })
    ).rejects.toThrow('Check the product details.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const invalidInputs: [string, unknown][] = [
    ['a non-object body', 'TEST-ONLY'],
    ['a null body', null],
    ['an array body', []],
    ['no name', { variants: input.variants }],
    ['no variants key', { name: 'TEST-ONLY' }],
    ['a client-owned stock field on the product', { ...input, stock: 5 }],
    ['a client-owned status', { ...input, status: 'active' }],
    ['a client-owned currency', { ...input, currency: 'INR' }],
    ['a client-owned workspace id', { ...input, workspaceId: WORKSPACE_ID }],
    ['an empty name', { ...input, name: '   ' }],
    ['an overlong name', { ...input, name: 'x'.repeat(201) }],
    ['a non-string description', { ...input, description: 5 }],
    ['an empty description', { ...input, description: '' }],
    ['an overlong description', { ...input, description: 'x'.repeat(5001) }],
    ['an empty category', { ...input, category: '' }],
    ['an overlong category', { ...input, category: 'x'.repeat(201) }],
    ['variants that are not an array', { ...input, variants: {} }],
    ['no variants', { ...input, variants: [] }],
    ['a variant that is not an object', { ...input, variants: [7] }],
    [
      'a client-owned stock quantity on a variant',
      { ...input, variants: [{ salePriceMinor: 1, stock: 5 }] },
    ],
    [
      'a client-owned effective price total',
      { ...input, variants: [{ salePriceMinor: 1, totalMinor: 1 }] },
    ],
    ['an empty label', { ...input, variants: [{ salePriceMinor: 1, label: '' }] }],
    ['an overlong sku', { ...input, variants: [{ salePriceMinor: 1, sku: 'x'.repeat(65) }] }],
    ['a negative price', { ...input, variants: [{ salePriceMinor: -1 }] }],
    ['a fractional price', { ...input, variants: [{ salePriceMinor: 1.5 }] }],
    ['a missing price', { ...input, variants: [{}] }],
    ['both prices', { ...input, variants: [{ salePriceMinor: 1, regularPriceMinor: 2 }] }],
    [
      'a discount without regular price',
      { ...input, variants: [{ salePriceMinor: 2, discount: { kind: 'flat', amountMinor: 1 } }] },
    ],
    [
      'a discount above regular price',
      {
        ...input,
        variants: [{ regularPriceMinor: 2, discount: { kind: 'flat', amountMinor: 3 } }],
      },
    ],
    ['a control character', { ...input, name: 'test\u0000name' }],
    [
      'mixed structured variants',
      { ...input, variants: [input.variants[0], { label: 'Other', salePriceMinor: 1 }] },
    ],
    [
      'duplicate normalized option names',
      {
        ...input,
        variants: [
          {
            regularPriceMinor: 1,
            options: [
              { name: 'Size', value: 'S' },
              { name: 'size', value: 'L' },
            ],
          },
        ],
      },
    ],
    [
      'duplicate structured combinations',
      {
        ...input,
        variants: [
          input.variants[0],
          { ...input.variants[1], options: [{ name: ' size ', value: 's' }] },
        ],
      },
    ],
    [
      'too many variants',
      {
        ...input,
        variants: Array.from({ length: PRODUCT_VARIANTS_MAX + 1 }, (_, i) => ({
          label: `V${i}`,
          salePriceMinor: 1,
        })),
      },
    ],
    ['a negative regular price', { ...input, variants: [{ regularPriceMinor: -1 }] }],
    [
      'a negative purchase price',
      { ...input, variants: [{ salePriceMinor: 1, purchasePriceMinor: -1 }] },
    ],
    ['tax above the bound', { ...input, variants: [{ salePriceMinor: 1, taxBasisPoints: 10001 }] }],
    [
      'an unknown discount kind',
      { ...input, variants: [{ regularPriceMinor: 1, discount: { kind: 'free' } }] },
    ],
    ['an empty options list', { ...input, variants: [{ salePriceMinor: 1, options: [] }] }],
    ['options that are not an array', { ...input, variants: [{ salePriceMinor: 1, options: {} }] }],
    [
      'too many options',
      {
        ...input,
        variants: [
          {
            salePriceMinor: 1,
            options: Array.from({ length: 9 }, (_, index) => ({ name: `N${index}`, value: 'v' })),
          },
        ],
      },
    ],
    [
      'an invalid option',
      { ...input, variants: [{ salePriceMinor: 1, options: [{ name: '', value: 'v' }] }] },
    ],
  ];

  it.each(invalidInputs)('rejects %s before any network call', async (_name, value) => {
    expect(createProductInputSchema.safeParse(value).success).toBe(false);
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, untyped(value), { idempotencyKey: KEY })
    ).rejects.toThrow('Check the product details.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['undefined key', undefined],
    ['null key', null],
    ['numeric key', 123],
    ['object key', {}],
    ['an empty key', ''],
    ['a key with spaces', 'with spaces'],
    ['a key with a line break', 'line\nbreak'],
    ['a key that is too long', 'k'.repeat(129)],
  ])('rejects %s before any network call', async (_name, idempotencyKey) => {
    const fetchMock = responseFetch(() =>
      Response.json({ product: publicProduct() }, { status: 201 })
    );
    await expect(
      createProduct(setup(fetchMock), WORKSPACE_ID, input, {
        idempotencyKey: idempotencyKey as string,
      })
    ).rejects.toThrow('A valid product idempotency key is required.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is typed so that server-owned fields and an empty request do not compile', () => {
    const withStock: CreateProductInput = {
      name: 'TEST-ONLY',
      variants: [
        {
          salePriceMinor: 1,
          // @ts-expect-error stock is server-owned and not part of the request contract
          stock: 1,
        },
      ],
    };
    // @ts-expect-error a product needs a name and variants
    const empty: CreateProductInput = {};
    expect([withStock, empty]).toHaveLength(2);
  });
});
