import { createApiClient, getCustomerDirectoryDetail, listCustomerDirectory } from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const item = { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Customer', phoneLast4: '0100' };
const detail = {
  ...item,
  channels: ['whatsapp'],
  customerSince: '2026-01-01T00:00:00.000Z',
  tags: [],
  orders: null,
};

/** A real typed transport with disposable mock data. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('listCustomerDirectory', () => {
  it('posts the search and cursor in a body with no URL data, abort and no-store', async () => {
    const { client, fetchMock } = setup(Response.json({ items: [item], nextCursor: 'next_-1' }));
    const signal = new AbortController().signal;
    await expect(
      listCustomerDirectory(
        client,
        WORKSPACE_ID,
        { search: ' TEST ', cursor: 'abc_-123' },
        { signal }
      )
    ).resolves.toEqual({ items: [item], nextCursor: 'next_-1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://api.test/api/workspaces/${WORKSPACE_ID}/customers/search`);
    expect(init).toMatchObject({ method: 'POST', signal, cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({ search: 'TEST', cursor: 'abc_-123' });
  });

  it('lists with an empty body when no search is given', async () => {
    const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: null }));
    await listCustomerDirectory(client, WORKSPACE_ID, {});
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({});
  });

  it('keeps a refusal as a typed error and rejects private response fields', async () => {
    const refused = setup(
      Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })
    );
    await expect(listCustomerDirectory(refused.client, WORKSPACE_ID, {})).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
    });
    const malformed = setup(
      Response.json({ items: [{ ...item, phoneE164: '+12025550100' }], nextCursor: null })
    );
    await expect(listCustomerDirectory(malformed.client, WORKSPACE_ID, {})).rejects.toThrow();
  });

  it('validates the input before any network call', async () => {
    const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: null }));
    await expect(listCustomerDirectory(client, WORKSPACE_ID, { search: 'a' })).rejects.toThrow();
    await expect(
      listCustomerDirectory(client, WORKSPACE_ID, { search: 'abc\u0000' })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getCustomerDirectoryDetail', () => {
  it('reads one customer by opaque id with abort and no-store', async () => {
    const { client, fetchMock } = setup(Response.json(detail));
    const signal = new AbortController().signal;
    await expect(
      getCustomerDirectoryDetail(client, WORKSPACE_ID, CUSTOMER_ID, { signal })
    ).resolves.toEqual(detail);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${WORKSPACE_ID}/customers/${CUSTOMER_ID}`
    );
    expect(init).toMatchObject({ method: 'GET', signal, cache: 'no-store' });
  });

  it('refuses a malformed id before the network and a response with a balance or PII field', async () => {
    const { client, fetchMock } = setup(Response.json({ ...detail, outstandingMinor: 1 }));
    await expect(getCustomerDirectoryDetail(client, WORKSPACE_ID, '../orders')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(getCustomerDirectoryDetail(client, WORKSPACE_ID, CUSTOMER_ID)).rejects.toThrow();
  });

  it('preserves not-found and forbidden statuses', async () => {
    for (const status of [403, 404]) {
      const { client } = setup(
        Response.json(
          { error: { code: status === 403 ? 'forbidden' : 'not_found', message: 'x' } },
          { status }
        )
      );
      await expect(
        getCustomerDirectoryDetail(client, WORKSPACE_ID, CUSTOMER_ID)
      ).rejects.toMatchObject({ status });
    }
  });
});
