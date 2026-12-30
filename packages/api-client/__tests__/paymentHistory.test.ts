import { ApiError, createApiClient, getPaymentHistory } from '../src';
import { ORDER_ID, WORKSPACE_ID } from './utils/orderFixtures';

const scope = { workspaceId: WORKSPACE_ID, orderId: ORDER_ID };
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const page = {
  items: [
    {
      id,
      kind: 'payment',
      amountMinor: 5050,
      method: 'upi',
      recordedByMemberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      recordedAt: '2026-12-01T10:00:00.000Z',
    },
  ],
  nextCursor: id,
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getPaymentHistory', () => {
  it('reads only this order, passes the bounded query, abort signal and no-store, and validates the page', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const controller = new AbortController();
    await expect(
      getPaymentHistory(client, scope, { limit: 25, cursor: id }, { signal: controller.signal })
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/payment-history`
    );
    expect([...parsed.searchParams.entries()]).toEqual([
      ['limit', '25'],
      ['cursor', id],
    ]);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeDefined();
  });

  it('does not send a cursor on the first page', async () => {
    const { client, fetchMock } = createClient(Response.json({ items: [], nextCursor: null }));
    await expect(getPaymentHistory(client, scope, { limit: 25 })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(new URL(String(fetchMock.mock.calls[0]![0])).searchParams.has('cursor')).toBe(false);
  });

  it('rejects non-success responses with the server status and never accepts extra private fields', async () => {
    const refused = createClient(
      Response.json({ error: { code: 'forbidden', message: 'Forbidden.' } }, { status: 403 })
    );
    await expect(getPaymentHistory(refused.client, scope, { limit: 25 })).rejects.toBeInstanceOf(
      ApiError
    );
    const invalid = createClient(
      Response.json({ ...page, items: [{ ...page.items[0], reference: 'private' }] })
    );
    await expect(getPaymentHistory(invalid.client, scope, { limit: 25 })).rejects.toThrow();
  });
});
