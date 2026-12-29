import { ApiError, createApiClient, getOrderDetail } from '../src';
import { ORDER_DETAIL, ORDER_ID, WORKSPACE_ID } from './utils/orderFixtures';

/** Builds a client whose fetch always answers with the given response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getOrderDetail', () => {
  it('reads the order detail from the workspace-scoped path', async () => {
    const { client, fetchMock } = createClient(Response.json({ order: ORDER_DETAIL }));
    await getOrderDetail(client, { workspaceId: WORKSPACE_ID, orderId: ORDER_ID });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`http://api.test/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`);
    expect(init?.method).toBe('GET');
  });

  it('returns the order with its payment summary', async () => {
    const { client } = createClient(Response.json({ order: ORDER_DETAIL }));
    await expect(
      getOrderDetail(client, { workspaceId: WORKSPACE_ID, orderId: ORDER_ID })
    ).resolves.toMatchObject({
      orderNumber: 'ORD-000123',
      payment: { remainingMinor: 110790 },
    });
  });

  it('throws the API error envelope for a not-found order', async () => {
    const { client } = createClient(
      Response.json({ error: { code: 'not_found', message: 'Order not found.' } }, { status: 404 })
    );
    const failure = await getOrderDetail(client, {
      workspaceId: WORKSPACE_ID,
      orderId: ORDER_ID,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('rejects a body that does not match the order contract', async () => {
    const { client } = createClient(Response.json({ order: { id: ORDER_ID } }));
    await expect(
      getOrderDetail(client, { workspaceId: WORKSPACE_ID, orderId: ORDER_ID })
    ).rejects.toThrow();
  });

  it('passes the abort signal to the request', async () => {
    const { client, fetchMock } = createClient(Response.json({ order: ORDER_DETAIL }));
    const controller = new AbortController();
    await getOrderDetail(
      client,
      { workspaceId: WORKSPACE_ID, orderId: ORDER_ID },
      { signal: controller.signal }
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeDefined();
  });
});
