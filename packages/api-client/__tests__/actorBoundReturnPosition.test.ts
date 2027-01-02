import {
  ApiError,
  createApiClient,
  createScopedApiClient,
  getActorBoundReturnPosition,
} from '../src';
import { LINE_ID, ORDER_ID, WORKSPACE_ID } from './utils/orderFixtures';
const scope = {
  workspaceId: WORKSPACE_ID,
  orderId: ORDER_ID,
  memberId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
};
const position = {
  orderId: ORDER_ID,
  orderVersion: 4,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [
    { orderItemId: LINE_ID, orderedQuantity: 2, deductedQuantity: 2, restockedQuantity: null },
  ],
};
const envelope = {
  workspaceId: scope.workspaceId,
  memberId: scope.memberId,
  userId: scope.userId,
  position,
};
function response(body: unknown = envelope, cache = 'private, no-store') {
  return Response.json(body, { headers: { 'cache-control': cache } });
}
function fixture(reply = response()) {
  const fetcher = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => reply);
  const client = createApiClient('https://synthetic.invalid', { fetch: fetcher });
  return { client, fetcher };
}
it('sends exact strict actor body to read-only POST and never a legacy GET', async () => {
  const f = fixture();
  await expect(
    getActorBoundReturnPosition(f.client, scope, { isCurrent: () => true })
  ).resolves.toEqual(position);
  const [url, init] = f.fetcher.mock.calls[0]!;
  expect(String(url)).toContain('/return-position/actor-bound');
  expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
  expect(JSON.parse(String(init?.body))).toEqual({
    expectedMemberId: scope.memberId,
    expectedUserId: scope.userId,
  });
});
it.each([
  { ...envelope, userId: scope.memberId },
  { ...envelope, memberId: scope.userId },
  { ...envelope, workspaceId: scope.userId },
  { ...envelope, position: { ...position, orderId: scope.memberId } },
  { ...envelope, extra: 'PRIVATE' },
  { ...envelope, position: { ...position, onHand: 100 } },
])('rejects mismatched or excessive actor response', async (body) => {
  const f = fixture(response(body));
  await expect(
    getActorBoundReturnPosition(f.client, scope, { isCurrent: () => true })
  ).rejects.toMatchObject({ status: 502, code: 'response_actor_mismatch' });
});
it('rejects cacheable successful response', async () => {
  const f = fixture(response(envelope, 'public'));
  await expect(
    getActorBoundReturnPosition(f.client, scope, { isCurrent: () => true })
  ).rejects.toMatchObject({ status: 502 });
});
it.each([401, 403, 404])(
  'returns only concrete retired refusal %s without decoding the private body',
  async (status) => {
    const reply = Response.json({ error: { message: 'PRIVATE' } }, { status });
    const decode = jest.spyOn(reply, 'json');
    let live = true;
    const f = fixture(reply);
    f.fetcher.mockImplementation(async () => {
      live = false;
      return reply;
    });
    await expect(
      getActorBoundReturnPosition(f.client, scope, { isCurrent: () => live })
    ).rejects.toMatchObject({ constructor: ApiError, status, message: 'Request failed' });
    expect(decode).not.toHaveBeenCalled();
  }
);
it('retired nested scoped credential read never reaches fetch', async () => {
  let live = true;
  let release!: (v: string) => void;
  let started!: () => void;
  const began = new Promise<void>((r) => {
    started = r;
  });
  const cookie = new Promise<string>((r) => {
    release = r;
  });
  const fetcher = jest.fn(async () => response());
  const root = createApiClient('https://synthetic.invalid', {
    fetch: fetcher,
    auth: {
      usesBrowserCookies: false,
      getCookie: () => {
        started();
        return cookie;
      },
    },
  });
  const scoped = createScopedApiClient(root, () => live)!;
  const result = getActorBoundReturnPosition(scoped, scope, { isCurrent: () => live });
  await began;
  live = false;
  release('synthetic');
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).not.toHaveBeenCalled();
});
