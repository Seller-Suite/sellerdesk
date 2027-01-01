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
