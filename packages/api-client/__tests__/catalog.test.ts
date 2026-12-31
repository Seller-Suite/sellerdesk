import type { InferResponseType } from 'hono/client';

import { createApiClient, listCatalogProducts, listCatalogVariants } from '../src';
import type { ApiClient } from '../src/client';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const VARIANT = '33333333-3333-4333-8333-333333333333';
const CURSOR = '44444444-4444-4444-8444-444444444444';
const product = {
  id: PRODUCT,
  name: 'TEST-ONLY Product',
  description: null,
  category: 'TEST',
  version: 1,
};
const variant = {
  id: VARIANT,
  productId: PRODUCT,
  productName: product.name,
  sku: 'TEST-SKU',
  label: 'TEST-ONLY Variant',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 2,
};

/** Captures the real typed client's transport without contacting an external API. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

it('passes product literal search, cursor and abort signal unchanged to the workspace endpoint', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [product], cursor: CURSOR }));
  const signal = new AbortController().signal;
  await expect(
    listCatalogProducts(client, WORKSPACE, { limit: 25, q: 'TEST%_', cursor: CURSOR }, { signal })
  ).resolves.toEqual({ items: [product], cursor: CURSOR });
  const [raw, init] = fetchMock.mock.calls[0]!;
  const url = new URL(String(raw));
  expect(url.pathname).toBe(`/api/workspaces/${WORKSPACE}/products`);
  expect(url.searchParams.get('q')).toBe('TEST%_');
  expect(url.searchParams.get('cursor')).toBe(CURSOR);
  expect(url.searchParams.get('limit')).toBe('25');
  expect(init?.method).toBe('GET');
  expect(init?.signal).toBe(signal);
});

it('passes selected product and search to the variant endpoint and uses server stock figures', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [variant], cursor: null }));
  await expect(
    listCatalogVariants(client, WORKSPACE, { productId: PRODUCT, q: 'TEST-SKU' })
  ).resolves.toEqual({ items: [variant], cursor: null });
  const url = new URL(String(fetchMock.mock.calls[0]![0]));
  expect(url.pathname).toBe(`/api/workspaces/${WORKSPACE}/products/variants`);
  expect(url.searchParams.get('productId')).toBe(PRODUCT);
  expect(url.searchParams.get('q')).toBe('TEST-SKU');
});

it('rejects inconsistent stock and fields outside the public allowlist', async () => {
  const bad = setup(Response.json({ items: [{ ...variant, available: 8 }], cursor: null }));
  await expect(listCatalogVariants(bad.client, WORKSPACE)).rejects.toThrow();
  const internal = setup(
    Response.json({ items: [{ ...variant, purchasePriceMinor: 1000 }], cursor: null })
  );
  await expect(listCatalogVariants(internal.client, WORKSPACE)).rejects.toThrow();
});

it('preserves the membership error envelope', async () => {
  const { client } = setup(
    Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })
  );
  await expect(listCatalogProducts(client, WORKSPACE)).rejects.toMatchObject({
    status: 403,
    code: 'forbidden',
  });
});

it('omits optional filters for a default product list and sends only requested variant limit and cursor', async () => {
  const products = setup(Response.json({ items: [], cursor: null }));
  await listCatalogProducts(products.client, WORKSPACE);
  const url = new URL(String(products.fetchMock.mock.calls[0]![0]));
  expect(url.search).toBe('');
  const variants = setup(Response.json({ items: [], cursor: null }));
  await listCatalogVariants(variants.client, WORKSPACE, { limit: 10, cursor: CURSOR });
  const variantsUrl = new URL(String(variants.fetchMock.mock.calls[0]![0]));
  expect(variantsUrl.searchParams.get('limit')).toBe('10');
  expect(variantsUrl.searchParams.get('cursor')).toBe(CURSOR);
  expect(variantsUrl.searchParams.has('productId')).toBe(false);
});

it('preserves a rejected variant list response instead of presenting an empty inventory', async () => {
  const { client } = setup(
    Response.json({ error: { code: 'not_found', message: 'Missing workspace' } }, { status: 404 })
  );
  await expect(listCatalogVariants(client, WORKSPACE)).rejects.toMatchObject({
    status: 404,
    code: 'not_found',
  });
});

it.each([
  ['workspace_not_found', 404, 'Workspace not found.'],
  ['forbidden', 403, 'You do not have permission to do this.'],
])(
  'turns the %s refusal of a re-checked actor on a later page into an ApiError and returns no rows',
  async (code, status, message) => {
    const envelope = { error: { code, message } };
    const products = setup(Response.json(envelope, { status }));
    await expect(
      listCatalogProducts(products.client, WORKSPACE, { limit: 25, cursor: CURSOR })
    ).rejects.toMatchObject({ name: 'ApiError', status, code, message });
    const variants = setup(Response.json(envelope, { status }));
    await expect(
      listCatalogVariants(variants.client, WORKSPACE, {
        limit: 25,
        cursor: CURSOR,
        productId: PRODUCT,
      })
    ).rejects.toMatchObject({ name: 'ApiError', status, code, message });
    expect(products.fetchMock).toHaveBeenCalledTimes(1);
    expect(variants.fetchMock).toHaveBeenCalledTimes(1);
  }
);

it('keeps the typed read response of every catalog list exact after the actor re-check', () => {
  type Products = ApiClient['api']['workspaces'][':workspaceId']['products'];
  type Page<T> = Extract<T, { items: unknown }>;
  type ProductPage = Page<InferResponseType<Products['$get'], 200>>;
  type VariantPage = Page<InferResponseType<Products['variants']['$get'], 200>>;
  type NamePage = Page<InferResponseType<Products['options']['$get'], 200>>;
  type ValuePage = Page<
    InferResponseType<Products['options'][':optionNameId']['values']['$get'], 200>
  >;
  // A type that had been erased to unknown or never would make these assignments or the expected error below fail to compile.
  const productVersion: ProductPage['items'][number]['version'] = 1;
  const variantOnHand: VariantPage['items'][number]['onHand'] = 9;
  const optionName: NamePage['items'][number]['name'] = 'Flavor';
  const optionValue: ValuePage['items'][number]['value'] = 'Mango';
  // @ts-expect-error a field the contract does not define must not exist on the typed page
  const unknownField: ProductPage['items'][number]['purchasePriceMinor'] = 1;
  expect([productVersion, variantOnHand, optionName, optionValue, unknownField]).toEqual([
    1,
    9,
    'Flavor',
    'Mango',
    1,
  ]);
});
