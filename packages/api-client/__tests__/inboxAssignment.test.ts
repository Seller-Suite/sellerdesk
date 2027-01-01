import {
  ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE,
  getActorBoundAssignment,
  changeActorBoundAssignment,
  listActorBoundAssignmentMembers,
  AssignmentAttemptRetiredError,
  AssignmentResponseMismatchError,
  ApiError,
  changeConversationAssignment,
  createApiClient,
  createInboxAssignmentClient,
  getConversationAssignment,
  listAssignableMembers,
} from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const CONVERSATION_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const scope = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };
const assignment = {
  conversationId: CONVERSATION_ID,
  assigneeMemberId: MEMBER_ID,
  assignmentRevision: 5,
};
const OTHER_CONVERSATION_ID = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1';

type FetchCall = [RequestInfo | URL, RequestInit?];

/** Builds a client around a synthetic response and records the request it sent. */
function createClient(
  response: Response,
  options: Parameters<typeof createInboxAssignmentClient>[1] = {}
) {
  const fetchMock = jest.fn<Promise<Response>, FetchCall>(async () => response);
  return {
    client: createInboxAssignmentClient('http://api.test', { ...options, fetch: fetchMock }),
    fetchMock,
  };
}

describe('getConversationAssignment', () => {
  it('reads only this conversation, bypasses caches and validates the answer', async () => {
    const { client, fetchMock } = createClient(Response.json(assignment));
    const controller = new AbortController();
    await expect(
      getConversationAssignment(client, scope, { signal: controller.signal })
    ).resolves.toEqual(assignment);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/conversations/${CONVERSATION_ID}/assignment`
    );
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', signal: controller.signal });
  });

  it('turns an error envelope into an ApiError and refuses a malformed success body', async () => {
    const missing = createClient(
      Response.json(
        { error: { code: 'conversation_not_found', message: 'Not found.' } },
        { status: 404 }
      )
    );
    await expect(getConversationAssignment(missing.client, scope)).rejects.toMatchObject({
      status: 404,
      code: 'conversation_not_found',
    });
    const malformed = createClient(Response.json({ conversationId: 'x' }));
    await expect(getConversationAssignment(malformed.client, scope)).rejects.toThrow();
  });
});

describe('public projection and conversation verification', () => {
  it.each([
    [
      'an answer about another conversation',
      { ...assignment, conversationId: OTHER_CONVERSATION_ID },
    ],
    [
      'an answer that leaks the previous assignee',
      { ...assignment, previousAssigneeMemberId: MEMBER_ID },
    ],
    ['an answer carrying the retired version field', { ...assignment, version: 5 }],
    ['an answer without a revision', { conversationId: CONVERSATION_ID, assigneeMemberId: null }],
  ])('refuses %s when reading', async (_label, body) => {
    const { client } = createClient(Response.json(body));
    await expect(getConversationAssignment(client, scope)).rejects.toThrow();
  });

  it.each([
    [
      'an answer about another conversation',
      { ...assignment, conversationId: OTHER_CONVERSATION_ID, changed: true },
    ],
    [
      'an answer that leaks the previous assignee',
      { ...assignment, changed: true, previousAssigneeMemberId: null },
    ],
    ['an answer without the changed flag', assignment],
  ])('refuses %s when changing', async (_label, body) => {
    const { client } = createClient(Response.json(body));
    await expect(
      changeConversationAssignment(client, scope, {
        assigneeMemberId: MEMBER_ID,
        expectedAssignmentRevision: 4,
      })
    ).rejects.toThrow();
  });

  it('names the mismatch, and accepts the same id in a different letter case', async () => {
    const mismatch = createClient(
      Response.json({ ...assignment, conversationId: OTHER_CONVERSATION_ID })
    );
    await expect(getConversationAssignment(mismatch.client, scope)).rejects.toThrow(
      ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE
    );
    const upper = { ...assignment, conversationId: CONVERSATION_ID.toUpperCase() };
    const sameId = createClient(Response.json(upper));
    await expect(getConversationAssignment(sameId.client, scope)).resolves.toEqual(upper);
  });
});

describe('changeConversationAssignment', () => {
  const input = { assigneeMemberId: MEMBER_ID, expectedAssignmentRevision: 4 };

  it.each([
    ['another handler than the one requested', { assigneeMemberId: OTHER_CONVERSATION_ID }],
    ['no handler when one was requested', { assigneeMemberId: null }],
    ['a change that skipped a revision', { assignmentRevision: 7 }],
    ['a change that did not move the revision', { assignmentRevision: 4 }],
    ['a no-op reporting an older revision', { changed: false, assignmentRevision: 3 }],
  ])('refuses %s', async (_label, override) => {
    const { client } = createClient(
      Response.json({ ...assignment, assignmentRevision: 5, changed: true, ...override })
    );
    const failure = await changeConversationAssignment(client, scope, input).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(AssignmentResponseMismatchError);
    expect(failure).toMatchObject({ message: ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE });
  });

  it('accepts a no-op that reports a newer stored revision', async () => {
    const result = { ...assignment, assignmentRevision: 9, changed: false };
    const { client } = createClient(Response.json(result));
    await expect(changeConversationAssignment(client, scope, input)).resolves.toEqual(result);
  });

  it('puts the target and the expected assignment revision as JSON and validates the result', async () => {
    const result = { ...assignment, changed: true };
    const { client, fetchMock } = createClient(Response.json(result));
    await expect(changeConversationAssignment(client, scope, input)).resolves.toEqual(result);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/conversations/${CONVERSATION_ID}/assignee`
    );
    expect(init).toMatchObject({ method: 'PUT' });
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it('sends unassignment as a null assignee', async () => {
    const { client, fetchMock } = createClient(
      Response.json({ ...assignment, assigneeMemberId: null, assignmentRevision: 6, changed: true })
    );
    await changeConversationAssignment(client, scope, {
      assigneeMemberId: null,
      expectedAssignmentRevision: 5,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      assigneeMemberId: null,
      expectedAssignmentRevision: 5,
    });
  });

  it.each([
    [409, 'assignment_conflict'],
    [422, 'assignee_unavailable'],
    [403, 'forbidden'],
  ])('surfaces a %i refusal as an ApiError with the stable code %s', async (status, code) => {
    const { client } = createClient(Response.json({ error: { code, message: 'No.' } }, { status }));
    const failure = await changeConversationAssignment(client, scope, input).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status, code });
  });
});

describe('createInboxAssignmentClient', () => {
  it('sends the browser session cookie when the app uses browser cookies', async () => {
    const { client, fetchMock } = createClient(Response.json(assignment), {
      auth: { usesBrowserCookies: true },
    });
    await getConversationAssignment(client, scope);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'include' });
  });

  it('attaches the stored native cookie by hand and never the browser credentials', async () => {
    const { client, fetchMock } = createClient(Response.json(assignment), {
      auth: { usesBrowserCookies: false, getCookie: () => 'session=abc' },
    });
    await getConversationAssignment(client, scope);
    const init = fetchMock.mock.calls[0]![1];
    expect(init).toMatchObject({ credentials: 'omit' });
    expect(new Headers(init?.headers).get('Cookie')).toBe('session=abc');
  });
});

describe('listAssignableMembers', () => {
  const member = (id: string, displayName: string, role: string) => ({
    id,
    displayName,
    role,
    joinedAt: '2026-05-01T10:00:00.000Z',
  });

  it('reads the existing member list for this workspace and returns only assignable members', async () => {
    const members = [member(MEMBER_ID, 'Asha', 'agent'), member(CONVERSATION_ID, 'Ravi', 'owner')];
    const fetchMock = jest.fn<Promise<Response>, FetchCall>(async () => Response.json({ members }));
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    await expect(listAssignableMembers(client, WORKSPACE_ID)).resolves.toEqual(members);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/members`);
    expect(init).toMatchObject({ cache: 'no-store' });
  });

  it('throws an ApiError when the caller may not view members', async () => {
    const client = createApiClient('http://api.test', {
      fetch: async () =>
        Response.json({ error: { code: 'forbidden', message: 'No.' } }, { status: 403 }),
    });
    await expect(listAssignableMembers(client, WORKSPACE_ID)).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
    });
  });
});

describe('staged actor-bound assignment', () => {
  const envelope = { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, assignment };
  it('sends exact actor and scope without store or legacy fallback', async () => {
    const { client, fetchMock } = createClient(Response.json(envelope));
    const attempt = { ...scope, memberId: MEMBER_ID, client, isCurrent: () => true };
    await expect(getActorBoundAssignment(client, attempt)).resolves.toEqual(assignment);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/assignment/actor-bound');
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      body: JSON.stringify({ expectedMemberId: MEMBER_ID }),
    });
  });
  it('refuses actor or result mismatch and never uses legacy routes', async () => {
    const { client, fetchMock } = createClient(
      Response.json({ ...envelope, memberId: OTHER_CONVERSATION_ID })
    );
    const attempt = { ...scope, memberId: MEMBER_ID, client, isCurrent: () => true };
    await expect(getActorBoundAssignment(client, attempt)).rejects.toBeInstanceOf(
      AssignmentResponseMismatchError
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('does not decode retired success or dispatch subsequent requests', async () => {
    const response = Response.json(envelope);
    const decode = jest.spyOn(response, 'json');
    const { client, fetchMock } = createClient(response);
    let current = true;
    const attempt = { ...scope, memberId: MEMBER_ID, client, isCurrent: () => current };
    const pending = getActorBoundAssignment(client, attempt);
    current = false;
    await expect(pending).rejects.toBeInstanceOf(AssignmentAttemptRetiredError);
    await expect(listActorBoundAssignmentMembers(client, attempt)).rejects.toBeInstanceOf(
      AssignmentAttemptRetiredError
    );
    expect(decode).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('preserves retired refusal status without decoding the private body', async () => {
    const response = Response.json({ private: 'do not decode' }, { status: 403 });
    const decode = jest.spyOn(response, 'json');
    const { client } = createClient(response);
    let current = true;
    const attempt = { ...scope, memberId: MEMBER_ID, client, isCurrent: () => current };
    const pending = changeActorBoundAssignment(client, attempt, {
      assigneeMemberId: null,
      expectedAssignmentRevision: 5,
    });
    current = false;
    await expect(pending).rejects.toMatchObject({ status: 403 });
    expect(decode).not.toHaveBeenCalled();
  });
});
