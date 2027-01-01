import {
  createActorBoundInboxOutboundClient,
  createApiClient,
  InboxOutboundAttemptRetiredError,
  retryActorBoundInboxMessage,
  sendActorBoundInboxMessage,
} from '../src';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const userId = uuid(2);
const memberId = uuid(3);
const conversationId = uuid(4);
const messageId = uuid(5);
const clientMessageId = uuid(6);
const input = { text: 'Synthetic text', clientMessageId, isPrivate: false };
const result = {
  id: messageId,
  conversationId,
  isPrivate: false,
  deliveryStatus: 'pending',
  retryEligible: false,
  partialDelivery: false,
  sendAbandoned: false,
};
const sendResponse = { workspaceId, userId, memberId, clientMessageId, result };
const retryResponse = { workspaceId, userId, memberId, result };
const request = { expectedUserId: userId, expectedMemberId: memberId, input };
const rootClient = createApiClient('https://api.invalid');
const path = `https://api.invalid/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}/messages`;

function setup(
  fetch: typeof globalThis.fetch,
  auth: Parameters<typeof createActorBoundInboxOutboundClient>[2]['auth'] = {
    usesBrowserCookies: true,
  }
) {
  const client = createActorBoundInboxOutboundClient(rootClient, 'https://api.invalid', {
    fetch,
    auth,
  });
  const attempt = Object.freeze({
    client,
    rootClient,
    workspaceId,
    userId,
    memberId,
    conversationId,
    sessionId: 'exact-local-session',
  });
  return { client, attempt };
}

it('sends a canonical private body, no-store, single dedicated POST and no raw session ID', async () => {
  const transport = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(sendResponse, { status: 202 })
  );
  const { client, attempt } = setup(transport);
  await expect(sendActorBoundInboxMessage(client, attempt, () => true, input)).resolves.toEqual({
    status: 202,
    ...sendResponse,
  });
  expect(transport).toHaveBeenCalledTimes(1);
  const [url, init] = transport.mock.calls[0]!;
  expect(String(url)).toBe(path + '/actor-bound');
  expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'include' });
  expect(JSON.parse(String(init?.body))).toEqual(request);
});

it('uses exact message id for one retry and accepts a replay-reconciled server status without claiming delivery', async () => {
  const response = { ...retryResponse, result: { ...result, deliveryStatus: 'sent' } };
  const transport = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(response, { status: 202 })
  );
  const { client, attempt } = setup(transport);
  await expect(
    retryActorBoundInboxMessage(client, attempt, () => true, messageId, {
      acknowledgeDuplicate: true,
    })
  ).resolves.toEqual(response);
  expect(transport).toHaveBeenCalledTimes(1);
  const [url, init] = transport.mock.calls[0]!;
  expect(String(url)).toBe(path + '/' + messageId + '/retry/actor-bound');
  expect(JSON.parse(String(init?.body))).toEqual({
    expectedUserId: userId,
    expectedMemberId: memberId,
    input: { acknowledgeDuplicate: true },
  });
});

it('does not fall back to legacy routes on an older API', async () => {
  const transport = jest.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 404 })
  );
  const { client, attempt } = setup(transport);
  await expect(
    sendActorBoundInboxMessage(client, attempt, () => true, input)
  ).rejects.toMatchObject({ status: 404 });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(String(transport.mock.calls[0]![0])).toBe(path + '/actor-bound');
});

it('rejects invalid root identity, malformed path and absent local session before credentials', async () => {
  const getCookie = jest.fn();
  const transport = jest.fn();
  const { client, attempt } = setup(transport, { usesBrowserCookies: false, getCookie });
  await expect(
    sendActorBoundInboxMessage(
      client,
      { ...attempt, rootClient: createApiClient('https://api.invalid') },
      () => true,
      input
    )
  ).rejects.toBeInstanceOf(InboxOutboundAttemptRetiredError);
  await expect(
    sendActorBoundInboxMessage(client, { ...attempt, sessionId: '' }, () => true, input)
  ).rejects.toBeInstanceOf(InboxOutboundAttemptRetiredError);
  await expect(
    sendActorBoundInboxMessage(client, { ...attempt, conversationId: 'invalid' }, () => true, input)
  ).rejects.toThrow();
  expect(getCookie).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each(['send', 'retry'] as const)(
  'retires a native %s while credentials await, with no transport',
  async (operation) => {
    let release!: (cookie: string) => void;
    const getCookie = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        })
    );
    const transport = jest.fn();
    const { client, attempt } = setup(transport, { usesBrowserCookies: false, getCookie });
    let generation = 0;
    const exact = generation;
    const live = () => generation === exact;
    const call =
      operation === 'send'
        ? sendActorBoundInboxMessage(client, attempt, live, input)
        : retryActorBoundInboxMessage(client, attempt, live, messageId, {
            acknowledgeDuplicate: false,
          });
    expect(getCookie).toHaveBeenCalledTimes(1);
    generation += 2; // A→B→A must have a new generation, not revive the captured one.
    release('session=synthetic-new');
    await expect(call).rejects.toBeInstanceOf(InboxOutboundAttemptRetiredError);
    expect(transport).not.toHaveBeenCalled();
  }
);

it.each([202, 401, 403, 404])(
  'never decodes retired response %s or refreshes a replacement actor',
  async (status) => {
    const nativeResponse = Response.json(sendResponse, { status });
    const json = jest.spyOn(nativeResponse, 'json');
    const onUnauthorized = jest.fn();
    let live = true;
    const { client, attempt } = setup(
      async () => {
        live = false;
        return nativeResponse;
      },
      { usesBrowserCookies: true, onUnauthorized }
    );
    const call = sendActorBoundInboxMessage(client, attempt, () => live, input);
    if (status === 202) await expect(call).rejects.toBeInstanceOf(InboxOutboundAttemptRetiredError);
    else await expect(call).rejects.toMatchObject({ status, code: 'unknown_error' });
    expect(json).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();
  }
);

it('discards an answer retired during body decoding', async () => {
  let live = true;
  const response = Response.json(sendResponse, { status: 202 });
  jest.spyOn(response, 'json').mockImplementation(async () => {
    live = false;
    return sendResponse;
  });
  const { client, attempt } = setup(async () => response);
  await expect(
    sendActorBoundInboxMessage(client, attempt, () => live, input)
  ).rejects.toBeInstanceOf(InboxOutboundAttemptRetiredError);
});

it.each([
  { ...sendResponse, workspaceId: uuid(7) },
  { ...sendResponse, userId: uuid(7) },
  { ...sendResponse, memberId: uuid(7) },
  { ...sendResponse, clientMessageId: uuid(7) },
  { ...sendResponse, result: { ...result, conversationId: uuid(7) } },
  { ...sendResponse, result: { ...result, deliveryStatus: 'delivered' } },
  { ...sendResponse, result: { ...result, providerMessageId: 'secret' } },
])('rejects mismatched actor, delivery state or extra provider fields: %o', async (answer) => {
  const { client, attempt } = setup(async () => Response.json(answer, { status: 202 }));
  await expect(sendActorBoundInboxMessage(client, attempt, () => true, input)).rejects.toThrow();
});

it('does not accept retry response for another message', async () => {
  const { client, attempt } = setup(async () =>
    Response.json({ ...retryResponse, result: { ...result, id: uuid(7) } }, { status: 202 })
  );
  await expect(
    retryActorBoundInboxMessage(client, attempt, () => true, messageId, {
      acknowledgeDuplicate: false,
    })
  ).rejects.toMatchObject({ status: 502 });
});

it('vetoes a stale root registration even while an independently supplied opening remains current', async () => {
  let release!: (cookie: string) => void;
  const getCookie = jest.fn(
    () =>
      new Promise<string>((resolve) => {
        release = resolve;
      })
  );
  const transport = jest.fn();
  let rootGeneration = 0;
  const { client, attempt } = setup(transport, {
    usesBrowserCookies: false,
    getCookie,
    captureRequestCurrent: () => {
      const captured = rootGeneration;
      return () => captured === rootGeneration;
    },
  });
  const call = sendActorBoundInboxMessage(client, attempt, () => true, input);
  expect(getCookie).toHaveBeenCalledTimes(1);
  rootGeneration += 2;
  release('session=synthetic-replacement');
  await expect(call).rejects.toMatchObject({ name: 'AbortError' });
  expect(transport).not.toHaveBeenCalled();
});

it('matches validated UUIDs by value for upper-case actor, conversation and message requests and response attestations', async () => {
  // Include hex letters so uppercase truly differs from the canonical wire spelling.
  const upper = (id: string) => id.toUpperCase();
  const ids = {
    workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    memberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    conversationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  };
  const messageId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const clientMessageId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const lowerResult = { ...result, id: messageId, conversationId: ids.conversationId };
  const first = { ...ids, clientMessageId, result: lowerResult };
  // The strict contract has no top-level conversationId (it is attested in result).
  const { conversationId: _conversationId, ...send } = first;
  const retry = {
    workspaceId: upper(ids.workspaceId),
    userId: upper(ids.userId),
    memberId: upper(ids.memberId),
    result: { ...lowerResult, id: upper(messageId), conversationId: upper(ids.conversationId) },
  };
  const transport = jest
    .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
    .mockResolvedValueOnce(Response.json(send, { status: 202 }))
    .mockResolvedValueOnce(Response.json(retry, { status: 202 }));
  const { client, attempt } = setup(transport);
  const upperAttempt = Object.freeze({
    ...attempt,
    workspaceId: upper(ids.workspaceId),
    userId: upper(ids.userId),
    memberId: upper(ids.memberId),
    conversationId: upper(ids.conversationId),
  });
  await expect(
    sendActorBoundInboxMessage(client, upperAttempt, () => true, {
      ...input,
      clientMessageId: upper(clientMessageId),
    })
  ).resolves.toEqual({ status: 202, ...send });
  const lowerAttempt = Object.freeze({ ...attempt, ...ids });
  await expect(
    retryActorBoundInboxMessage(client, lowerAttempt, () => true, messageId, {
      acknowledgeDuplicate: false,
    })
  ).resolves.toEqual(retry);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(String(transport.mock.calls[0]?.[0])).toContain(upper(ids.conversationId));
  expect(String(transport.mock.calls[1]?.[0])).toContain(messageId);
});
