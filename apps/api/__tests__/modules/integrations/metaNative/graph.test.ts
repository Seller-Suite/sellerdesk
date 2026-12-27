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
  await expect(call(input)).rejects.toMatchObject({ safeMessage: 'service_unavailable' });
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
