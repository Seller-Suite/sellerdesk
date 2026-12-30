import { createApiClient, searchOrderCustomers } from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const item = {
  customerId: '22222222-2222-4222-8222-222222222222',
  displayName: 'TEST-ONLY Customer',
  phoneLast4: '0100',
};

/** A real typed transport with disposable mock data. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}
it('posts explicit trimmed search in a body, no URL PII, with abort and no-store', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [item], hasMore: false }));
  const signal = new AbortController().signal;
  await expect(
    searchOrderCustomers(client, WORKSPACE_ID, { search: ' TEST ' }, { signal })
  ).resolves.toEqual({ items: [item], hasMore: false });
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toBe(`http://api.test/api/workspaces/${WORKSPACE_ID}/order-customers/search`);
  expect(init).toMatchObject({ method: 'POST', signal, cache: 'no-store' });
  expect(JSON.parse(String(init?.body))).toEqual({ search: 'TEST' });
});
it('preserves a forbidden result without returning stale data and rejects private response fields', async () => {
  const refused = setup(
    Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })
  );
  await expect(
    searchOrderCustomers(refused.client, WORKSPACE_ID, { search: 'TEST' })
  ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  const malformed = setup(
    Response.json({ items: [{ ...item, phoneE164: '+12025550100' }], hasMore: false })
  );
  await expect(
    searchOrderCustomers(malformed.client, WORKSPACE_ID, { search: 'TEST' })
  ).rejects.toThrow();
});
it('validates the search before network', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [], hasMore: false }));
  await expect(searchOrderCustomers(client, WORKSPACE_ID, { search: 'a' })).rejects.toThrow();
  await expect(
    searchOrderCustomers(client, WORKSPACE_ID, { search: 'abc\u0000' })
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
