import { createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';

import { createProductSubmission } from '@/catalog/createProductSubmission/createProductSubmission';
import type { SubmissionContext } from '@/catalog/createProductSubmission/types';

const input = { name: 'Test tea', variants: [{ regularPriceMinor: 4200 }] };
const id = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const timestamp = '2026-12-30T10:00:00.000Z';
const metadata = { version: 1, status: 'active', createdAt: timestamp, updatedAt: timestamp };
const product = {
  ...metadata,
  id,
  name: 'Test tea',
  category: null,
  description: null,
  currency: 'INR',
  variants: [
    {
      ...metadata,
      id: '6b2c3d4e-5f6a-4b7c-8d8e-0f1a2b3c4d5e',
      productId: id,
      sku: null,
      label: null,
      salePriceMinor: 4200,
      taxBasisPoints: 0,
      stock: { onHand: 0, reserved: 0, available: 0 },
      details: { regularPriceMinor: 4200, discount: null, options: [] },
    },
  ],
};

/** Exercise the real Hono transport and product helper without sending traffic. */
function setup() {
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  const context: SubmissionContext = {
    client: createApiClient('http://api.test', { fetch: transport }),
    sessionId: 'session',
    userId: 'user',
    workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
    openId: 'one',
    permissions: ['products.write'],
    active: true,
    writeEnabled: true,
  };
  let sequence = 0;
  const key = jest.fn(() => 'test-key-' + ++sequence);
  const owner = createProductSubmission(key);
  const handle = owner.sync(context)!;
  return { owner, handle, transport, context, key };
}

/** Build a disposable server response. */
function response(status: number, body: unknown = { product }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

it.each<Partial<SubmissionContext>>([
  { active: false },
  { writeEnabled: false },
  { permissions: ['products.read'] },
  { sessionId: '' },
  { userId: ' ' },
  { workspaceId: '' },
  { openId: '' },
])('blocks incomplete or inactive context %j', async (change) => {
  const { owner, context, handle, transport } = setup();
  expect(owner.sync({ ...context, ...change })).toBeUndefined();
  expect(await handle.submit(input)).toEqual({ status: 'inactive' });
  expect(transport).not.toHaveBeenCalled();
});

it('requires a valid body and fresh key and sends only the draft fields once', async () => {
  const { handle, transport, key, context } = setup();
  expect(await handle.retry(input)).toEqual({ status: 'inactive' });
  expect(await handle.submit({ ...input, name: ' ' })).toEqual({ status: 'invalid' });
  const extra = { ...input, stock: 1 };
  expect(await handle.submit(extra)).toEqual({ status: 'invalid' });
  expect(key).not.toHaveBeenCalled();
  key.mockReturnValueOnce('bad key');
  expect(await handle.submit(input)).toEqual({ status: 'invalidKey' });
  transport.mockResolvedValueOnce(response(201));
  const result = handle.submit(input);
  expect(await handle.submit(input)).toEqual({ status: 'busy' });
  expect(await result).toEqual({ status: 'confirmed', outcome: { product, replayed: false } });
  expect(await handle.submit(input)).toEqual({ status: 'completed' });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(String(transport.mock.calls[0][0])).toContain(
    '/workspaces/' + context.workspaceId + '/products'
  );
  expect(transport.mock.calls[0][1]?.body).toBe(JSON.stringify(input));
});

it.each(['lost', 'server', 'malformed'])(
  'allows only explicit identical retry after %s response',
  async (kind) => {
    const { owner, handle, key, transport } = setup();
    if (kind === 'lost') transport.mockRejectedValueOnce(new Error('private'));
    else
      transport.mockResolvedValueOnce(
        response(kind === 'server' ? 503 : 201, { product: { ...product, secret: true } })
      );
    const edited = JSON.parse(JSON.stringify(input));
    expect(await handle.submit(edited)).toEqual({ status: 'ambiguous' });
    expect(owner.needsReconciliation()).toBe(true);
    edited.variants[0].regularPriceMinor++;
    expect(await handle.retry(edited)).toEqual({ status: 'reconcile' });
    expect(await handle.submit(input)).toEqual({ status: 'reconcile' });
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockResolvedValueOnce(response(200));
    expect(await handle.retry(input)).toEqual({
      status: 'confirmed',
      outcome: { product, replayed: true },
    });
    expect(owner.needsReconciliation()).toBe(false);
    expect(key).toHaveBeenCalledTimes(1);
    expect(
      transport.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
    ).toEqual(['test-key-1', 'test-key-1']);
    expect(transport.mock.calls[1][1]?.body).toBe(transport.mock.calls[0][1]?.body);
  }
);

it.each([
  'close',
  'sessionId',
  'userId',
  'workspaceId',
  'openId',
  'permissions',
  'client',
  'disabled',
])('aborts and suppresses pending results on %s', async (field) => {
  const { owner, context, handle, transport } = setup();
  let finish!: (value: Response) => void;
  transport.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = handle.submit(input);
  const signal = transport.mock.calls[0][1]?.signal;
  if (field === 'close') handle.close();
  else if (field === 'disabled') owner.sync(null);
  else if (field === 'permissions')
    owner.sync({ ...context, permissions: ['products.write', 'products.read'] });
  else if (field === 'client') owner.sync({ ...context, client: setup().context.client });
  else owner.sync({ ...context, [field]: 'changed' });
  expect(signal?.aborted).toBe(true);
  finish(response(201));
  expect(await pending).toEqual({ status: 'inactive' });
  expect(await handle.retry(input)).toEqual({ status: 'inactive' });
  expect(owner.needsReconciliation()).toBe(true);
  const reopened = owner.sync(context)!;
  handle.close();
  expect(await reopened.submit(input)).toEqual({ status: 'reconcile' });
  expect(transport).toHaveBeenCalledTimes(1);
});

it('keeps sorted permissions stable and ignores a rejection after close', async () => {
  const { owner, context, transport } = setup();
  const handle = owner.sync({ ...context, permissions: ['products.read', 'products.write'] })!;
  owner.sync({ ...context, permissions: ['products.write', 'products.read'] });
  transport.mockRejectedValueOnce(new Error('cancelled'));
  const pending = handle.submit(input);
  handle.close();
  expect(await pending).toEqual({ status: 'inactive' });
  expect(owner.needsReconciliation()).toBe(true);
});

it.each([401, 403, 404])('locks the open after HTTP %i', async (status) => {
  const { handle, transport } = setup();
  transport.mockResolvedValueOnce(response(status, {}));
  expect(await handle.submit(input)).toEqual({ status: 'denied' });
  expect(await handle.retry(input)).toEqual({ status: 'denied' });
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([409, 422])(
  'allows correction after definitive HTTP %i but requires a fresh key',
  async (status) => {
    const { handle, transport, key } = setup();
    transport.mockResolvedValueOnce(
      response(status, { error: { code: 'sku_conflict', message: 'test' } })
    );
    expect(await handle.submit(input)).toEqual({
      status: status === 409 ? 'skuConflict' : 'rejected',
    });
    key.mockReturnValueOnce('test-key-1');
    expect(await handle.submit(input)).toEqual({ status: 'invalidKey' });
    transport.mockResolvedValueOnce(response(201, { product: { ...product, name: 'Changed' } }));
    expect((await handle.submit({ ...input, name: 'Changed' })).status).toBe('confirmed');
  }
);

it.each([403, 422, 409])('requires reconciliation after a refusal on retry %i', async (status) => {
  const { owner, handle, transport } = setup();
  transport
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(
      response(status, { error: { code: 'idempotency_conflict', message: 'test' } })
    );
  await handle.submit(input);
  expect(await handle.retry(input)).toEqual({ status: 'reconcile' });
  expect(owner.needsReconciliation()).toBe(true);
  expect(await handle.submit(input)).toEqual({ status: 'reconcile' });
});

it('guards the key provider against failure, reentrant sends and close', async () => {
  const { handle, transport, key } = setup();
  key.mockImplementationOnce(() => {
    throw new Error('no key');
  });
  expect(await handle.submit(input)).toEqual({ status: 'invalidKey' });
  let nested: ReturnType<typeof handle.submit> | undefined;
  key.mockImplementationOnce(() => {
    nested = handle.submit(input);
    handle.close();
    return 'unused';
  });
  expect(await handle.submit(input)).toEqual({ status: 'inactive' });
  expect(await nested).toEqual({ status: 'busy' });
  expect(transport).not.toHaveBeenCalled();
});

it('discards a lost response snapshot on close and requires reconciliation across opens', async () => {
  const { handle, owner, transport, context } = setup();
  transport.mockRejectedValueOnce(new Error('offline'));
  expect(await handle.submit(input)).toEqual({ status: 'ambiguous' });
  handle.close();
  const next = owner.sync({ ...context, openId: 'two' })!;
  expect(await handle.retry(input)).toEqual({ status: 'inactive' });
  expect(await next.retry(input)).toEqual({ status: 'reconcile' });
  expect(await next.submit(input)).toEqual({ status: 'reconcile' });
  expect(transport).toHaveBeenCalledTimes(1);
});

it('treats a structurally valid but inconsistent 201 as ambiguous, reusing only the original key/body', async () => {
  const { owner, handle, transport, key } = setup();
  transport.mockResolvedValueOnce(
    response(201, {
      product: {
        ...product,
        name: 'TEST-ONLY wrong product',
        variants: [{ ...product.variants[0], stock: { onHand: 5, reserved: 1, available: 4 } }],
      },
    })
  );
  expect(await handle.submit(input)).toEqual({ status: 'ambiguous' });
  expect(owner.needsReconciliation()).toBe(true);
  expect(await handle.submit({ ...input, name: 'Changed' })).toEqual({ status: 'reconcile' });
  expect(await handle.retry({ ...input, name: 'Changed' })).toEqual({ status: 'reconcile' });
  const currentProduct = {
    ...product,
    name: 'TEST-ONLY renamed after create',
    version: 2,
    variants: [
      { ...product.variants[0], version: 2, stock: { onHand: 5, reserved: 1, available: 4 } },
    ],
  };
  transport.mockResolvedValueOnce(response(200, { product: currentProduct }));
  expect(await handle.retry(input)).toEqual({
    status: 'confirmed',
    outcome: { product: currentProduct, replayed: true },
  });
  expect(transport).toHaveBeenCalledTimes(2);
  expect(key).toHaveBeenCalledTimes(1);
  expect(
    transport.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
  ).toEqual(['test-key-1', 'test-key-1']);
  expect(transport.mock.calls[0][1]?.body).toBe(transport.mock.calls[1][1]?.body);
});

it('rejects a serialized valid body that silently changes the typed draft before key or transport', async () => {
  const { handle, key, transport } = setup();
  const draft = { ...input };
  Object.defineProperty(draft, 'toJSON', {
    value: () => ({ ...input, name: 'TEST-ONLY changed by serialization' }),
  });
  transport.mockResolvedValueOnce(
    response(201, { product: { ...product, name: 'TEST-ONLY changed by serialization' } })
  );
  expect(await handle.submit(draft)).toEqual({ status: 'invalid' });
  expect(transport).not.toHaveBeenCalled();
  expect(key).not.toHaveBeenCalled();
});

it('rejects failed serialization before assigning a key', async () => {
  const { handle, key, transport } = setup();
  const draft = { ...input };
  Object.defineProperty(draft, 'toJSON', {
    value: () => {
      throw new Error('TEST-ONLY serialization failure');
    },
  });
  expect(await handle.submit(draft)).toEqual({ status: 'invalid' });
  expect(key).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

/** Create one product so the open is finished, then retire its scope. */
async function completeOpen(setupResult: ReturnType<typeof setup>) {
  setupResult.transport.mockResolvedValueOnce(response(201));
  expect((await setupResult.handle.submit(input)).status).toBe('confirmed');
}

describe('terminal opens survive close and resync', () => {
  it.each(['close', 'syncNull', 'client'])(
    'keeps a completed open completed after %s and resync of the same open',
    async (how) => {
      const state = setup();
      const { owner, handle, transport, context, key } = state;
      await completeOpen(state);
      if (how === 'close') handle.close();
      else if (how === 'syncNull') owner.sync(null);
      else owner.sync({ ...context, client: setup().context.client });
      const reopened = owner.sync(context)!;
      expect(await reopened.submit(input)).toEqual({ status: 'completed' });
      expect(await reopened.submit({ ...input, name: 'Another product' })).toEqual({
        status: 'completed',
      });
      expect(await reopened.retry(input)).toEqual({ status: 'completed' });
      expect(await handle.submit(input)).toEqual({ status: 'inactive' });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(key).toHaveBeenCalledTimes(1);
      expect(owner.needsReconciliation()).toBe(false);
    }
  );

  it.each([401, 403, 404])(
    'keeps an open denied by HTTP %i denied after close and resync',
    async (status) => {
      const { owner, handle, transport, context, key } = setup();
      transport.mockResolvedValueOnce(response(status, {}));
      expect(await handle.submit(input)).toEqual({ status: 'denied' });
      handle.close();
      const reopened = owner.sync(context)!;
      expect(await reopened.submit(input)).toEqual({ status: 'denied' });
      expect(await reopened.retry(input)).toEqual({ status: 'denied' });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(key).toHaveBeenCalledTimes(1);
    }
  );

  it.each<Partial<SubmissionContext>>([
    { sessionId: 'next-session' },
    { userId: 'next-user' },
    { permissions: ['products.write', 'products.read'] },
    { workspaceId: '4a7d2c0f-5b63-4f1c-8e8b-2d3c4e5f6071' },
  ])('does not reopen a completed open when only %j changes', async (change) => {
    const state = setup();
    const { owner, transport, context, key } = state;
    await completeOpen(state);
    const reopened = owner.sync({ ...context, ...change })!;
    expect(await reopened.submit(input)).toEqual({ status: 'completed' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(key).toHaveBeenCalledTimes(1);
  });

  it('allows another product only from a globally fresh open with its own key', async () => {
    const state = setup();
    const { owner, transport, context, key } = state;
    await completeOpen(state);
    const second = owner.sync({ ...context, openId: 'two' })!;
    transport.mockResolvedValueOnce(response(201, { product: { ...product, name: 'Second' } }));
    expect((await second.submit({ ...input, name: 'Second' })).status).toBe('confirmed');
    expect(await owner.sync(context)!.submit(input)).toEqual({ status: 'completed' });
    expect(
      transport.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
    ).toEqual(['test-key-1', 'test-key-2']);
    expect(key).toHaveBeenCalledTimes(2);
  });

  it('lets a fresh open start after a denied one', async () => {
    const { owner, handle, transport, context } = setup();
    transport.mockResolvedValueOnce(response(403, {}));
    expect(await handle.submit(input)).toEqual({ status: 'denied' });
    transport.mockResolvedValueOnce(response(201));
    const fresh = owner.sync({ ...context, openId: 'two' })!;
    expect((await fresh.submit(input)).status).toBe('confirmed');
  });

  it('keeps the reconciliation latch ahead of a denied terminal open', async () => {
    const { owner, handle, transport, context } = setup();
    transport.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(response(403, {}));
    expect(await handle.submit(input)).toEqual({ status: 'ambiguous' });
    expect(await handle.retry(input)).toEqual({ status: 'reconcile' });
    handle.close();
    const reopened = owner.sync(context)!;
    expect(await reopened.submit(input)).toEqual({ status: 'reconcile' });
    expect(owner.needsReconciliation()).toBe(true);
    const fresh = owner.sync({ ...context, openId: 'two' })!;
    expect(await fresh.submit(input)).toEqual({ status: 'reconcile' });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('does not mark an open finished when its result is discarded by close', async () => {
    const { owner, handle, transport, context } = setup();
    let finishRequest!: (value: Response) => void;
    transport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRequest = resolve;
        })
    );
    const pending = handle.submit(input);
    handle.close();
    finishRequest(response(201));
    expect(await pending).toEqual({ status: 'inactive' });
    expect(owner.needsReconciliation()).toBe(true);
    expect(await owner.sync(context)!.submit(input)).toEqual({ status: 'reconcile' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
