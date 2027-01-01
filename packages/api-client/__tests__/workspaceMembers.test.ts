import { MEMBER_ADMIN_ERROR_CODES, WorkspaceRole } from '@repo/contracts';

import {
  ApiError,
  changeWorkspaceMemberRole,
  createApiClient,
  getMemberManagement,
  removeWorkspaceMember,
} from '../src';

const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const memberId = '27c192dc-2546-4504-a680-8773a763bfd4';
const otherMemberId = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const BASE = `http://api.test/api/workspaces/${workspaceId}/members`;

const roster = {
  workspaceId,
  writesEnabled: true,
  currentMemberId: memberId,
  members: [
    {
      id: memberId,
      displayName: 'Synthetic Owner',
      role: WorkspaceRole.OWNER,
      joinedAt: '2026-12-01T10:00:00.000Z',
      version: '1764583200000000',
      isCurrent: true,
      assignableRoles: [],
      canRemove: false,
    },
  ],
};
const changed = {
  member: { id: otherMemberId, role: WorkspaceRole.MODERATOR, version: '2' },
  previousRole: WorkspaceRole.AGENT,
  replayed: false,
};
const removed = { memberId: otherMemberId, outcome: 'removed', replayed: false };

/** In-process client with a disposable transport; never contacts a remote endpoint. */
function setup(response: Response) {
  const fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response);
  return { fetch, client: createApiClient('http://api.test', { fetch }) };
}

/** Reads the header a request carried, whichever way the client attached it. */
function headerOf(call: [RequestInfo | URL, RequestInit?], name: string) {
  const [input, init] = call;
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  return headers.get(name);
}

describe('getMemberManagement', () => {
  it('reads only the addressed workspace, uncached, with the caller’s signal', async () => {
    const { client, fetch } = setup(Response.json(roster));
    const signal = new AbortController().signal;

    await expect(getMemberManagement(client, workspaceId, { signal })).resolves.toEqual(roster);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(`${BASE}/management`);
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBe(signal);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends the exact expected actor without moving it into the URL and refuses mismatched answers', async () => {
    const success = setup(Response.json(roster));
    await expect(
      getMemberManagement(success.client, workspaceId, { expectedMemberId: memberId })
    ).resolves.toEqual(roster);
    expect(headerOf(success.fetch.mock.calls[0]!, 'X-Expected-Member-Id')).toBe(memberId);
    expect(String(success.fetch.mock.calls[0]![0])).toBe(`${BASE}/management`);
    const wrong = setup(Response.json({ ...roster, currentMemberId: otherMemberId }));
    await expect(
      getMemberManagement(wrong.client, workspaceId, { expectedMemberId: memberId })
    ).rejects.toThrow(/different actor/);
    const bad = setup(Response.json(roster));
    await expect(
      getMemberManagement(bad.client, workspaceId, { expectedMemberId: 'invalid' })
    ).rejects.toThrow();
    expect(bad.fetch).not.toHaveBeenCalled();
  });

  it('rejects a workspace id that is not a uuid before sending anything', async () => {
    const { client, fetch } = setup(Response.json(roster));
    await expect(getMemberManagement(client, 'not-a-uuid')).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 500])(
    'throws an ApiError for HTTP %i without retrying',
    async (status) => {
      const { client, fetch } = setup(
        Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY refusal' } }, { status })
      );
      await expect(getMemberManagement(client, workspaceId)).rejects.toMatchObject({ status });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );

  it('refuses a body outside the contract instead of trusting it', async () => {
    const { client } = setup(Response.json({ currentMemberId: memberId, members: [{ id: 'x' }] }));
    await expect(getMemberManagement(client, workspaceId)).rejects.toThrow();
  });

  it('refuses a roster that names another workspace', async () => {
    const { client } = setup(Response.json({ ...roster, workspaceId: otherMemberId }));
    await expect(getMemberManagement(client, workspaceId)).rejects.toThrow(/different workspace/);
  });

  it('refuses a roster that offers changes while writes are disabled', async () => {
    const offering = {
      ...roster,
      writesEnabled: false,
      members: [{ ...roster.members[0], canRemove: true }],
    };
    const { client } = setup(Response.json(offering));
    await expect(getMemberManagement(client, workspaceId)).rejects.toThrow();
  });
});

describe('changeWorkspaceMemberRole', () => {
  const input = { role: WorkspaceRole.MODERATOR, expectedVersion: '1' };

  it('patches the member with the key header and the version, uncached', async () => {
    const { client, fetch } = setup(Response.json(changed));
    await expect(
      changeWorkspaceMemberRole(client, { workspaceId, memberId: otherMemberId }, input, {
        idempotencyKey: 'key-1',
      })
    ).resolves.toEqual(changed);

    const call = fetch.mock.calls[0]!;
    expect(String(call[0])).toBe(`${BASE}/${otherMemberId}`);
    expect(call[1]?.method).toBe('PATCH');
    expect(call[1]?.cache).toBe('no-store');
    expect(headerOf(call, 'Idempotency-Key')).toBe('key-1');
    expect(JSON.parse(String(call[1]?.body))).toEqual(input);
  });

  it('binds a role change to the expected actor and rejects a wrong-target success as unknown', async () => {
    const { client, fetch } = setup(
      Response.json({ ...changed, member: { ...changed.member, id: memberId } })
    );
    await expect(
      changeWorkspaceMemberRole(client, { workspaceId, memberId: otherMemberId }, input, {
        idempotencyKey: 'key-1',
        expectedMemberId: memberId,
      })
    ).rejects.toThrow(/Unexpected member change/);
    expect(headerOf(fetch.mock.calls[0]!, 'X-Expected-Member-Id')).toBe(memberId);
    expect(headerOf(fetch.mock.calls[0]!, 'Idempotency-Key')).toBe('key-1');
  });

  it('throws before sending for a key the server would reject or a body outside the contract', async () => {
    const { client, fetch } = setup(Response.json(changed));
    const scope = { workspaceId, memberId: otherMemberId };
    await expect(
      changeWorkspaceMemberRole(client, scope, input, { idempotencyKey: 'has space' })
    ).rejects.toThrow('idempotency key');
    await expect(
      changeWorkspaceMemberRole(
        client,
        scope,
        { role: 'god' as never, expectedVersion: '1' },
        { idempotencyKey: 'k' }
      )
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [409, MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT],
    [409, MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED],
    [403, 'forbidden'],
    [503, 'service_unavailable'],
  ])('throws an ApiError carrying HTTP %i and the %s code, once', async (status, code) => {
    const { client, fetch } = setup(
      Response.json({ error: { code, message: 'TEST-ONLY' } }, { status })
    );
    const failure = await changeWorkspaceMemberRole(
      client,
      { workspaceId, memberId: otherMemberId },
      input,
      { idempotencyKey: 'k' }
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status, code });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('removeWorkspaceMember', () => {
  it('posts the removal with the key header and the version', async () => {
    const { client, fetch } = setup(Response.json(removed));
    await expect(
      removeWorkspaceMember(
        client,
        { workspaceId, memberId: otherMemberId },
        { expectedVersion: '1' },
        {
          idempotencyKey: 'key-2',
        }
      )
    ).resolves.toEqual(removed);

    const call = fetch.mock.calls[0]!;
    expect(String(call[0])).toBe(`${BASE}/${otherMemberId}/remove`);
    expect(call[1]?.method).toBe('POST');
    expect(headerOf(call, 'Idempotency-Key')).toBe('key-2');
    expect(JSON.parse(String(call[1]?.body))).toEqual({ expectedVersion: '1' });
  });

  it('refuses a bad key or version before sending, and throws ApiError for a refusal', async () => {
    const { client, fetch } = setup(
      Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY' } }, { status: 403 })
    );
    const scope = { workspaceId, memberId: otherMemberId };
    await expect(
      removeWorkspaceMember(client, scope, { expectedVersion: '1' }, { idempotencyKey: '' })
    ).rejects.toThrow('idempotency key');
    await expect(
      removeWorkspaceMember(client, scope, { expectedVersion: 'abc' }, { idempotencyKey: 'k' })
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();

    await expect(
      removeWorkspaceMember(client, scope, { expectedVersion: '1' }, { idempotencyKey: 'k' })
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  });
});

it('binds a removal to the expected actor and refuses a mismatched outcome', async () => {
  const { client, fetch } = setup(Response.json({ ...removed, outcome: 'left' }));
  await expect(
    removeWorkspaceMember(
      client,
      { workspaceId, memberId: otherMemberId },
      { expectedVersion: '1' },
      { idempotencyKey: 'key-1', expectedMemberId: memberId }
    )
  ).rejects.toThrow(/Unexpected member removal/);
  expect(headerOf(fetch.mock.calls[0]!, 'X-Expected-Member-Id')).toBe(memberId);
});
