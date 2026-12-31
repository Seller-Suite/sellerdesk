import { ApiError, createApiClient, getReturnPosition } from '../src';
import { LINE_ID, ORDER_ID, WORKSPACE_ID } from './utils/orderFixtures';

const scope = { workspaceId: WORKSPACE_ID, orderId: ORDER_ID };
const position = {
  orderId: ORDER_ID,
  orderVersion: 5,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [
    { orderItemId: LINE_ID, orderedQuantity: 3, deductedQuantity: 3, restockedQuantity: null },
  ],
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getReturnPosition', () => {
  it('reads only this order with no-store and an abort signal, and returns the validated position', async () => {
    const { client, fetchMock } = createClient(Response.json(position));
    const controller = new AbortController();
    await expect(getReturnPosition(client, scope, { signal: controller.signal })).resolves.toEqual(
      position
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/return-position`
    );
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeDefined();
  });

  it.each([401, 403, 404])('throws an ApiError carrying status %s', async (status) => {
    const { client } = createClient(
      Response.json({ error: { code: 'refused', message: 'Refused.' } }, { status })
    );
    await expect(getReturnPosition(client, scope)).rejects.toMatchObject({
      constructor: ApiError,
      status,
    });
  });

  it('never accepts extra private fields, an unknown state or an empty line list', async () => {
    for (const body of [
      { ...position, onHand: 12 },
      { ...position, ledger: 'fine' },
      { ...position, lines: [] },
      { ...position, lines: [{ ...position.lines[0], variantId: ORDER_ID }] },
    ]) {
      const { client } = createClient(Response.json(body));
      await expect(getReturnPosition(client, scope)).rejects.toThrow();
    }
  });

  it('refuses a position that belongs to another order', async () => {
    const { client } = createClient(
      Response.json({ ...position, orderId: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a' })
    );
    await expect(getReturnPosition(client, scope)).rejects.toThrow(
      'return_position_order_mismatch'
    );
  });
});
