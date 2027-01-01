import { createApiClient } from '../src/client';
import {
  editProductMetadata,
  getProductMetadata,
  getProductMetadataReadiness,
} from '../src/editProductMetadata';

const scope = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '33333333-3333-4333-8333-333333333333',
  userId: '44444444-4444-4444-8444-444444444444',
  productId: '22222222-2222-4222-8222-222222222222',
};
const actor = { workspaceId: scope.workspaceId, memberId: scope.memberId, userId: scope.userId };
const input = {
  expectedMemberId: scope.memberId,
  expectedUserId: scope.userId,
  expectedVersion: 1,
  name: '  New ',
  description: null,
  category: 'Category',
};
const product = {
  id: scope.productId,
  name: 'New',
  description: null,
  category: 'Category',
  version: 2,
};
const path = `/api/workspaces/${scope.workspaceId}/products/${scope.productId}/metadata`;

function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

it('uses the real typed PATCH path, normalized body, no-store and exact response', async () => {
  const { client, fetchMock } = setup(Response.json({ actor, product }));
  const signal = new AbortController().signal;
  await expect(editProductMetadata(client, scope, input, signal)).resolves.toEqual({
    actor,
    product,
  });
  const [raw, init] = fetchMock.mock.calls[0]!;
  expect(new URL(String(raw)).pathname).toBe(path);
  expect(init?.method).toBe('PATCH');
  expect(init?.cache).toBe('no-store');
  expect(init?.signal).toBe(signal);
  expect(JSON.parse(String(init?.body))).toEqual({ ...input, name: 'New' });
});

it.each([
  { version: 1 },
  { version: 3 },
  { name: 'Wrong' },
  { id: scope.workspaceId },
  { sku: 'leak' },
])('refuses untrusted response (%p) without replay', async (change) => {
  const { client, fetchMock } = setup(Response.json({ actor, product: { ...product, ...change } }));
  await expect(editProductMetadata(client, scope, input)).rejects.toMatchObject({
    code: 'unknown_error',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('does not retry conflict or a lost response', async () => {
  const { client, fetchMock } = setup(
    Response.json(
      { error: { code: 'product_version_conflict', message: 'Conflict' } },
      { status: 409 }
    )
  );
  await expect(editProductMetadata(client, scope, input)).rejects.toMatchObject({
    status: 409,
    code: 'product_version_conflict',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('uses an exact fresh read for recovery, without conflating it with a mutation receipt', async () => {
  const { client, fetchMock } = setup(
    Response.json({ actor, product: { ...product, version: 7 } })
  );
  await expect(getProductMetadata(client, scope)).resolves.toEqual({
    actor,
    product: { ...product, version: 7 },
  });
  const [raw, init] = fetchMock.mock.calls[0]!;
  expect(new URL(String(raw)).pathname).toBe(path);
  expect(init?.method).toBe('GET');
  expect(init?.cache).toBe('no-store');
});

it('refuses mismatched draft member before dispatch and mismatched actor attestation on read/write', async () => {
  const wrongActor = { ...actor, memberId: scope.productId };
  const first = setup(Response.json({ actor, product }));
  await expect(
    editProductMetadata(first.client, scope, { ...input, expectedMemberId: scope.productId })
  ).rejects.toThrow('actor changed');
  expect(first.fetchMock).not.toHaveBeenCalled();
  const second = setup(Response.json({ actor: wrongActor, product }));
  await expect(editProductMetadata(second.client, scope, input)).rejects.toThrow('Unexpected');
  const third = setup(Response.json({ actor: wrongActor, product }));
  await expect(getProductMetadata(third.client, scope)).rejects.toThrow('Unexpected');
});

it('strict readiness attests exact actor and target, no legacy fallback, no write', async () => {
  const value = { actor, product, canEditMetadata: false };
  const { client, fetchMock } = setup(Response.json(value));
  const signal = new AbortController().signal;
  await expect(getProductMetadataReadiness(client, scope, signal)).resolves.toEqual(value);
  const [raw, init] = fetchMock.mock.calls[0]!;
  const url = new URL(String(raw));
  expect(url.pathname).toBe(path + '/edit-readiness');
  expect(url.searchParams.get('expectedMemberId')).toBe(scope.memberId);
  expect(url.searchParams.get('expectedUserId')).toBe(scope.userId);
  expect(init).toMatchObject({ method: 'GET', cache: 'no-store', signal });
  for (const bad of [
    { actor, product },
    { ...value, extra: true },
    { ...value, actor: { ...actor, memberId: scope.productId } },
    { ...value, product: { ...product, id: scope.workspaceId } },
  ]) {
    const trial = setup(Response.json(bad));
    await expect(getProductMetadataReadiness(trial.client, scope)).rejects.toThrow('Unexpected');
    expect(trial.fetchMock).toHaveBeenCalledTimes(1);
  }
  const old = setup(new Response(null, { status: 404 }));
  await expect(getProductMetadataReadiness(old.client, scope)).rejects.toMatchObject({
    status: 404,
  });
  expect(old.fetchMock).toHaveBeenCalledTimes(1);
});
