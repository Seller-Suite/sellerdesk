import { AiProposalScopeError, ApiError, createApiClient, requestAiProposal } from '../src';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OTHER_CONVERSATION_ID = '6e2d3c4b-5f60-4b7c-9d8e-0f1a2b3c4d5e';
const scope = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };
const body = {
  proposal: { kind: 'suggest_reply', scope, text: 'TEST-ONLY reply' },
  draftOnly: true,
  generatedAt: '2026-12-30T10:00:00.000Z',
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('requestAiProposal', () => {
  it('posts to this conversation only, with no body, no-store and the abort signal, and validates the answer', async () => {
    const { client, fetchMock } = createClient(Response.json(body));
    const controller = new AbortController();
    await expect(requestAiProposal(client, scope, { signal: controller.signal })).resolves.toEqual(
      body
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/${CONVERSATION_ID}/proposals`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(init?.body).toBeUndefined();
    expect(init?.signal).toBeDefined();
  });

  it.each([
    [403, 'forbidden'],
    [404, 'conversation_not_found'],
    [503, 'service_unavailable'],
  ])('throws an ApiError for a %i response', async (status, code) => {
    const { client } = createClient(
      Response.json({ error: { code, message: 'Refused.' } }, { status })
    );
    await expect(requestAiProposal(client, scope)).rejects.toMatchObject({
      name: 'ApiError',
      status,
      code,
    });
  });

  it('throws an ApiError for an answer outside the error envelope', async () => {
    const { client } = createClient(new Response('<html>', { status: 502 }));
    await expect(requestAiProposal(client, scope)).rejects.toBeInstanceOf(ApiError);
  });

  it('refuses an answer for another conversation or workspace', async () => {
    const foreign = {
      ...body,
      proposal: {
        ...body.proposal,
        scope: { workspaceId: WORKSPACE_ID, conversationId: OTHER_CONVERSATION_ID },
      },
    };
    const { client } = createClient(Response.json(foreign));
    await expect(requestAiProposal(client, scope)).rejects.toBeInstanceOf(AiProposalScopeError);
  });

  it.each([
    [
      'an executable draft',
      { ...body, proposal: { kind: 'draft_order', scope, executable: true, lines: [] } },
    ],
    ['a response not marked draft-only', { ...body, draftOnly: false }],
    ['an unknown extra field', { ...body, sent: true }],
  ])('rejects %s from the server', async (_name, value) => {
    const { client } = createClient(Response.json(value));
    await expect(requestAiProposal(client, scope)).rejects.toThrow();
  });
});

describe('requestAiProposal with current member proof', () => {
  const memberId = 'e1111111-1111-4111-8111-111111111111';
  it('sends a strict expected member and strips the validated attestation for consumers', async () => {
    const { client, fetchMock } = createClient(Response.json({ ...body, memberId }));
    await expect(requestAiProposal(client, scope, { expectedMemberId: memberId })).resolves.toEqual(
      body
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/${CONVERSATION_ID}/proposals/actor-bound`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: memberId });
  });

  it.each([
    body,
    { ...body, memberId: 'invalid' },
    { ...body, memberId: 'e2222222-2222-4222-8222-222222222222' },
    { ...body, memberId, extra: true },
  ])('rejects missing, malformed, mismatched, or excessive attestation', async (responseBody) => {
    const { client } = createClient(Response.json(responseBody));
    await expect(
      requestAiProposal(client, scope, { expectedMemberId: memberId })
    ).rejects.toThrow();
  });

  it('does not dispatch an invalid member proof', async () => {
    const { client, fetchMock } = createClient(Response.json(body));
    await expect(
      requestAiProposal(client, scope, { expectedMemberId: 'invalid' })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('strict mounted opening', () => {
  const memberId = 'e1111111-1111-4111-8111-111111111111';
  const userId = 'e0000000-1111-4111-8111-111111111111';
  const strict = () => ({
    expectedMemberId: memberId,
    expectedUserId: userId,
    isCurrent: () => true,
  });
  it('requires both attestations and never falls back when the older actor-bound route rejects the body', async () => {
    const successful = createClient(Response.json({ ...body, memberId, userId }));
    await expect(requestAiProposal(successful.client, scope, strict())).resolves.toEqual(body);
    expect(JSON.parse(String(successful.fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      expectedMemberId: memberId,
      expectedUserId: userId,
    });
    for (const value of [
      { ...body, memberId },
      { ...body, memberId, userId: CONVERSATION_ID },
    ]) {
      const rejected = createClient(Response.json(value));
      await expect(requestAiProposal(rejected.client, scope, strict())).rejects.toBeInstanceOf(
        AiProposalScopeError
      );
    }
    const old = createClient(new Response(null, { status: 422 }));
    await expect(requestAiProposal(old.client, scope, strict())).rejects.toMatchObject({
      status: 422,
    });
    expect(old.fetchMock).toHaveBeenCalledTimes(1);
    expect(String(old.fetchMock.mock.calls[0]?.[0])).toContain('/proposals/actor-bound');
  });

  it('checks the same exact native request after the asynchronous cookie lookup, not just before it', async () => {
    let release!: (cookie: string) => void;
    let generation = 0;
    const captured = generation;
    const getCookie = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        })
    );
    const transport = jest.fn();
    const client = createApiClient('https://synthetic-ai.invalid', {
      fetch: transport,
      auth: { usesBrowserCookies: false, getCookie },
    });
    const outstanding = requestAiProposal(client, scope, {
      ...strict(),
      isCurrent: () => generation === captured,
    });
    expect(getCookie).toHaveBeenCalledTimes(1);
    generation += 2; // an ABA is not the same opening
    release('TEST=replacement');
    await expect(outstanding).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([200, 401, 403, 404])(
    'keeps late status %i only, never decodes the retired body',
    async (status) => {
      let current = true;
      const response = Response.json({ ...body, memberId, userId }, { status });
      const json = jest.spyOn(response, 'json');
      const client = createApiClient('https://synthetic-ai.invalid', {
        fetch: async () => {
          current = false;
          return response;
        },
      });
      const work = requestAiProposal(client, scope, { ...strict(), isCurrent: () => current });
      if (status === 200) await expect(work).rejects.toMatchObject({ name: 'AbortError' });
      else await expect(work).rejects.toMatchObject({ status, code: 'unknown_error' });
      expect(json).not.toHaveBeenCalled();
    }
  );

  it('discards a success whose body decoder completes after the child is retired', async () => {
    let current = true;
    const response = Response.json({ ...body, memberId, userId });
    jest.spyOn(response, 'json').mockImplementation(async () => {
      current = false;
      return { ...body, memberId, userId };
    });
    const { client } = createClient(response);
    await expect(
      requestAiProposal(client, scope, { ...strict(), isCurrent: () => current })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
