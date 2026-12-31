import { ApiError, createApiClient, getOrder, listOrders, searchOrders } from '../src';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';

/** Creates a fake network transport answering every request with one response. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    response.clone()
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

const reads: [string, (client: ReturnType<typeof setup>['client']) => Promise<unknown>][] = [
  ['list', (client) => listOrders(client, WORKSPACE, { limit: 25 })],
  ['search', (client) => searchOrders(client, WORKSPACE, { limit: 25, search: 'asha' })],
  ['detail', (client) => getOrder(client, WORKSPACE, ORDER)],
];

const REFUSALS: [string, number, string][] = [
  ['a stale or rebound member, or a suspended workspace', 404, 'workspace_not_found'],
  ['a role without orders.read', 403, 'forbidden'],
];

describe.each(reads)('the %s read', (_name, read) => {
  it.each(REFUSALS)(
    'keeps the status and code of a refusal for %s',
    async (_label, status, code) => {
      const { client } = setup(Response.json({ error: { code, message: 'Refused' } }, { status }));
      const failure = await read(client).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect(failure).toMatchObject({ status, code });
    }
  );

  it('never turns a refusal body into data, even when it also carries order-shaped fields', async () => {
    const { client } = setup(
      Response.json(
        {
          error: { code: 'forbidden', message: 'Refused' },
          items: [{ id: ORDER }],
          order: { id: ORDER },
        },
        { status: 403 }
      )
    );
    await expect(read(client)).rejects.toBeInstanceOf(ApiError);
  });
});
