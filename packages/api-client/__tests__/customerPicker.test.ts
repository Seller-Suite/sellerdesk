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
it('sends 120 emoji or Malayalam code points, accepts matching long names, and refuses 121 or a lone surrogate before network', async () => {
  const emoji = '\u{1F600}'.repeat(120);
  const malayalam = 'മ'.repeat(120);
  const longItem = { ...item, displayName: emoji };
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    Response.json({ items: [longItem], hasMore: false })
  );
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  await expect(searchOrderCustomers(client, WORKSPACE_ID, { search: emoji })).resolves.toEqual({
    items: [longItem],
    hasMore: false,
  });
  await searchOrderCustomers(client, WORKSPACE_ID, { search: malayalam });
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({ search: malayalam });
  const sent = fetchMock.mock.calls.length;
  for (const search of ['\u{1F600}'.repeat(121), 'abc\ud83d', 'abc\ude00']) {
    await expect(searchOrderCustomers(client, WORKSPACE_ID, { search })).rejects.toThrow();
  }
  expect(fetchMock).toHaveBeenCalledTimes(sent);
  const tooLong = setup(
    Response.json({ items: [{ ...item, displayName: '\u{1F600}'.repeat(121) }], hasMore: false })
  );
  await expect(
    searchOrderCustomers(tooLong.client, WORKSPACE_ID, { search: 'TEST' })
  ).rejects.toThrow();
});
