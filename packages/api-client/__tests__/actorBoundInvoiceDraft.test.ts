import {
  createActorBoundInvoiceDraftClient,
  InvoiceDraftAttemptRetiredError,
  readActorBoundInvoiceDraft,
} from '../src';
import { ORDER_DETAIL, ORDER_ID, WORKSPACE_ID } from './utils/orderFixtures';

const MEMBER_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const OTHER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const { id, version, orderNumber, currency, status, paymentStatus, totals, payment } = ORDER_DETAIL;
const order = {
  id,
  version,
  orderNumber,
  currency,
  status,
  paymentStatus,
  totals,
  payment,
  items: ORDER_DETAIL.items.map(({ variantId: _variant, sku: _sku, ...line }) => line),
};
const fixture = { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, order };

/** Creates a request-local opening with a real typed transport and controlled fetch. */
function setup(
  fetchMock: typeof fetch,
  auth?: NonNullable<Parameters<typeof createActorBoundInvoiceDraftClient>[1]>['auth']
) {
  const client = createActorBoundInvoiceDraftClient('https://api.test', { fetch: fetchMock, auth });
  const attempt = Object.freeze({
    client,
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    orderId: ORDER_ID,
    userId: 'user',
    sessionId: 'session',
  });
  return { client, attempt };
}

describe('actor-bound internal invoice draft client', () => {
  it('POSTs only expected member, no-store, exact order and workspace', async () => {
    const fetchMock = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(fixture)
    );
    const { client, attempt } = setup(fetchMock);
    await expect(readActorBoundInvoiceDraft(client, attempt, () => true)).resolves.toEqual(fixture);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      `https://api.test/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/invoice-draft`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER_ID });
  });

  it.each([
    { ...fixture, memberId: OTHER_ID },
    { ...fixture, workspaceId: OTHER_ID },
    { ...fixture, order: { ...order, id: OTHER_ID } },
  ])('rejects foreign response identity', async (answer) => {
    const { client, attempt } = setup(async () => Response.json(answer));
    await expect(readActorBoundInvoiceDraft(client, attempt, () => true)).rejects.toMatchObject({
      status: 502,
      code: 'response_actor_mismatch',
    });
  });

  it('rejects unexpected private customer or line fields', async () => {
    const { client, attempt } = setup(async () =>
      Response.json({ ...fixture, order: ORDER_DETAIL })
    );
    await expect(readActorBoundInvoiceDraft(client, attempt, () => true)).rejects.toThrow();
  });

  it('does not obtain credentials or dispatch for a retired opening', async () => {
    const fetchMock = jest.fn();
    const getCookie = jest.fn();
    const { client, attempt } = setup(fetchMock, { usesBrowserCookies: false, getCookie });
    await expect(readActorBoundInvoiceDraft(client, attempt, () => false)).rejects.toBeInstanceOf(
      InvoiceDraftAttemptRetiredError
    );
    expect(getCookie).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retires while awaiting native credentials before dispatch', async () => {
    let complete!: (value: string) => void;
    const fetchMock = jest.fn();
    const { client, attempt } = setup(fetchMock, {
      usesBrowserCookies: false,
      getCookie: () =>
        new Promise<string>((resolve) => {
          complete = resolve;
        }),
    });
    let current = true;
    const call = readActorBoundInvoiceDraft(client, attempt, () => current);
    current = false;
    complete('synthetic=session');
    await expect(call).rejects.toBeInstanceOf(InvoiceDraftAttemptRetiredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([200, 401, 403, 404])(
    'does not decode a late body for status %s',
    async (responseStatus) => {
      let current = true;
      const response = new Response('{}', { status: responseStatus });
      const json = jest.spyOn(response, 'json');
      const onUnauthorized = jest.fn();
      const { client, attempt } = setup(
        async () => {
          current = false;
          return response;
        },
        { usesBrowserCookies: true, onUnauthorized }
      );
      const call = readActorBoundInvoiceDraft(client, attempt, () => current);
      if (responseStatus === 200) {
        await expect(call).rejects.toBeInstanceOf(InvoiceDraftAttemptRetiredError);
      } else {
        await expect(call).rejects.toMatchObject({ status: responseStatus, code: 'unknown_error' });
      }
      expect(json).not.toHaveBeenCalled();
      expect(onUnauthorized).not.toHaveBeenCalled();
    }
  );

  it('discards decoded response when the opening retires during JSON decoding', async () => {
    let current = true;
    const response = Response.json(fixture);
    jest.spyOn(response, 'json').mockImplementation(async () => {
      current = false;
      return fixture;
    });
    const { client, attempt } = setup(async () => response);
    await expect(readActorBoundInvoiceDraft(client, attempt, () => current)).rejects.toBeInstanceOf(
      InvoiceDraftAttemptRetiredError
    );
  });
});
