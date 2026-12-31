import { DEFAULT_BUSINESS_CATEGORY, IDEMPOTENCY_KEY_HEADER, WorkspaceRole } from '@repo/contracts';

import { ApiError, createApiClient, createWorkspace, listWorkspaces } from '../src';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT = { name: 'Acme', category: DEFAULT_BUSINESS_CATEGORY, country: 'IN', currency: 'INR' };

/** Builds a client whose fetch always answers with the given response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('createWorkspace', () => {
  it('posts the input with the idempotency key header', async () => {
    const { client, fetchMock } = createClient(
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );
    await createWorkspace(client, INPUT, { idempotencyKey: 'key-1' });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://api.test/api/workspaces');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe('key-1');
    expect(JSON.parse(String(init?.body))).toEqual(INPUT);
  });

  it('returns the workspace and marks a 201 as new', async () => {
    const { client } = createClient(Response.json({ workspace: WORKSPACE }, { status: 201 }));
    await expect(createWorkspace(client, INPUT, { idempotencyKey: 'key-1' })).resolves.toEqual({
      workspace: WORKSPACE,
      replayed: false,
    });
  });

  it('marks a 200 as a replay of the first attempt', async () => {
    const { client } = createClient(Response.json({ workspace: WORKSPACE }, { status: 200 }));
    await expect(
      createWorkspace(client, INPUT, { idempotencyKey: 'key-1' })
    ).resolves.toMatchObject({
      replayed: true,
    });
  });

  it('throws the API error envelope for a failed response', async () => {
    const { client } = createClient(
      Response.json(
        { error: { code: 'plan_limit_reached', message: 'Limit reached' } },
        { status: 403 }
      )
    );
    const failure = await createWorkspace(client, INPUT, { idempotencyKey: 'key-1' }).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 403, code: 'plan_limit_reached' });
  });

  it('rejects a success body that is not a workspace', async () => {
    const { client } = createClient(Response.json({ nope: true }, { status: 201 }));
    await expect(createWorkspace(client, INPUT, { idempotencyKey: 'key-1' })).rejects.toThrow();
  });
});

describe('listWorkspaces', () => {
  it('returns the workspaces the user belongs to', async () => {
    const { client, fetchMock } = createClient(Response.json({ workspaces: [WORKSPACE] }));
    await expect(listWorkspaces(client)).resolves.toEqual([WORKSPACE]);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://api.test/api/workspaces');
    expect(init?.method).toBe('GET');
  });

  it('returns an empty list for a user with no workspace', async () => {
    const { client } = createClient(Response.json({ workspaces: [] }));
    await expect(listWorkspaces(client)).resolves.toEqual([]);
  });

  it('throws an ApiError for a failed response', async () => {
    const { client } = createClient(
      Response.json({ error: { code: 'unauthorized', message: 'Sign in.' } }, { status: 401 })
    );
    await expect(listWorkspaces(client)).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
    });
    await expect(listWorkspaces(client)).rejects.toBeInstanceOf(ApiError);
  });

  it('rejects a success status other than 200, even with a valid body', async () => {
    const { client } = createClient(Response.json({ workspaces: [WORKSPACE] }, { status: 203 }));
    await expect(listWorkspaces(client)).rejects.toThrow('Unexpected workspace list response.');
  });

  it('rejects a list that names a workspace twice', async () => {
    const { client } = createClient(Response.json({ workspaces: [WORKSPACE, WORKSPACE] }));
    await expect(listWorkspaces(client)).rejects.toThrow('Unexpected workspace list response.');
  });

  it('passes its signal to the request and throws, instead of returning, when aborted while the body arrives', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBeDefined();
      const response = Response.json({ workspaces: [WORKSPACE] });
      const json = response.json.bind(response);
      response.json = async () => {
        const body = await json();
        controller.abort();
        return body;
      };
      return response;
    });
    const client = createApiClient('http://api.test', { fetch: fetchMock });

    await expect(listWorkspaces(client, { signal: controller.signal })).rejects.toThrow();
  });

  it('turns a 401 and a 403 into ApiErrors the caller can tell apart from a failure that may pass', async () => {
    for (const status of [401, 403]) {
      const { client } = createClient(
        Response.json({ error: { code: 'unauthorized', message: 'No.' } }, { status })
      );
      await expect(listWorkspaces(client)).rejects.toMatchObject({ status });
    }
  });

  it('rejects a body that is not a workspace list', async () => {
    const { client } = createClient(Response.json({ workspaces: [{ id: 1 }] }));
    await expect(listWorkspaces(client)).rejects.toThrow();
  });
});
