import { graphClient } from '../../../../src/modules/integrations/metaNative/metaGraphClient';

// Simulate Graph and an atomic two-key reservation without making network requests.
function fixture() {
  const request = jest.fn().mockResolvedValue(new Response('canary', { status: 503 }));
  const redis = { eval: jest.fn().mockResolvedValue(1) };
  const call = graphClient(
    { META_GRAPH_API_VERSION: 'v23.0' },
    { request, redis, timeoutMs: 1000, workspaceLimit: 10, channelLimit: 5 }
  );
  const scope = { id: '12', workspaceId: 'w', channelId: 'c', token: 'private-canary' };
  return { request, redis, call, scope };
}
it('fails closed before dispatch and never retries ambiguous POSTs', async () => {
  const { call, redis, request, scope } = fixture();
  const input = { ...scope, method: 'POST', endpoint: 'messages', body: 'fixture' } as const;
  redis.eval.mockRejectedValueOnce(new Error('canary')).mockResolvedValueOnce(0);
  await expect(call(input)).rejects.toMatchObject({
    type: 'budget',
    safeMessage: 'service_unavailable',
  });
  await expect(call(input)).rejects.toMatchObject({ safeMessage: 'rate_limited' });
  expect(request).not.toHaveBeenCalled();
  await expect(call(input)).rejects.toMatchObject({ safeMessage: 'unknown_outcome' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('https://graph.facebook.com/v23.0/12/messages');
  expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer private-canary');
});
it.each([
  [190, 'channel_disconnected'],
  [613, 'rate_limited'],
  [100, 'provider_rejected'],
])('maps code %s without response text', async (code, safeMessage) => {
  const { request, call, scope } = fixture();
  request.mockResolvedValueOnce(
    Response.json({ error: { code, message: 'canary' } }, { status: 400 })
  );
  await expect(call({ ...scope, method: 'GET', endpoint: 'health' })).rejects.toEqual({
    httpStatus: 400,
    code,
    subcode: undefined,
    type: 'graph',
    safeMessage,
  });
});

it('reserves a new budget for every idempotent retry', async () => {
  const { request, redis, call, scope } = fixture();
  request
    .mockRejectedValueOnce(new Error('canary'))
    .mockResolvedValueOnce(Response.json({ id: '12' }));
  await expect(call({ ...scope, method: 'GET', endpoint: 'metadata' })).resolves.toEqual({
    id: '12',
  });
  expect(redis.eval).toHaveBeenCalledTimes(2);
});

it('rejects an invalid version, unsafe id or blank token before reserving budget', async () => {
  const { call, scope, request, redis } = fixture();
  for (const version of [undefined, 'v1/extra']) {
    expect(() =>
      graphClient(
        { META_GRAPH_API_VERSION: version },
        { request, redis, timeoutMs: 500, workspaceLimit: 1, channelLimit: 1 }
      )
    ).toThrow(expect.objectContaining({ safeMessage: 'service_unavailable' }));
  }
  for (const invalid of [{ id: '12?token=bad' }, { token: '  ' }]) {
    await expect(
      call({ ...scope, ...invalid, method: 'GET', endpoint: 'health' })
    ).rejects.toMatchObject({ safeMessage: 'validation_failed' });
  }
  expect(redis.eval).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('distinguishes budget deferral from a Graph throttle after dispatch', async () => {
  const { call, scope, request, redis } = fixture();
  const input = { ...scope, method: 'POST', endpoint: 'media', body: 'fixture' } as const;
  redis.eval.mockResolvedValueOnce(0);
  await expect(call(input)).rejects.toMatchObject({
    type: 'budget',
    httpStatus: 429,
    safeMessage: 'rate_limited',
  });
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(
    Response.json({ error: { code: 4, error_subcode: 17, message: 'canary' } }, { status: 429 })
  );
  await expect(call(input)).rejects.toEqual({
    type: 'graph',
    httpStatus: 429,
    safeMessage: 'rate_limited',
    code: 4,
    subcode: 17,
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it('bounds read retries on timeouts and malformed success responses', async () => {
  const { call, scope, request, redis } = fixture();
  request
    .mockResolvedValueOnce(new Response('', { status: 408 }))
    .mockResolvedValueOnce(new Response('not JSON'))
    .mockRejectedValueOnce(new Error('canary'));
  await expect(call({ ...scope, method: 'GET', endpoint: 'templates' })).rejects.toMatchObject({
    httpStatus: 0,
    safeMessage: 'provider_unavailable',
  });
  expect(request).toHaveBeenCalledTimes(3);
  expect(redis.eval).toHaveBeenCalledTimes(3);
});
