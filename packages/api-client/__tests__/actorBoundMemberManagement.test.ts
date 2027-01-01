import { WorkspaceRole } from '@repo/contracts';
import { createApiClient, getActorBoundMemberManagement } from '../src';
const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const memberId = '27c192dc-2546-4504-a680-8773a763bfd4';
const other = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const roster = {
  workspaceId,
  currentMemberId: memberId,
  writesEnabled: false,
  members: [
    {
      id: memberId,
      displayName: 'Synthetic Private Name',
      role: WorkspaceRole.AGENT,
      joinedAt: '2026-12-01T10:00:00.000Z',
      version: '1',
      isCurrent: true,
      assignableRoles: [],
      canRemove: false,
    },
  ],
};
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function setup(
  fetcher: typeof fetch,
  getCookie: () => string | Promise<string> = () => 'fixture=only'
) {
  let current = true;
  const client = createApiClient('http://api.test', {
    auth: { usesBrowserCookies: false, getCookie },
    fetch: fetcher,
  });
  return {
    attempt: { client, workspaceId, expectedMemberId: memberId, isCurrent: () => current },
    retire: () => {
      current = false;
    },
  };
}
describe('exact guarded Team roster read', () => {
  it('uses the current actor header on the existing GET and no-store', async () => {
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(roster)
    );
    const { attempt } = setup(fetcher);
    await expect(getActorBoundMemberManagement(attempt)).resolves.toEqual(roster);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://api.test/api/workspaces/${workspaceId}/members/management`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(new Headers(init?.headers).get('X-Expected-Member-Id')).toBe(memberId);
  });
  it.each([
    { workspaceId: other },
    { currentMemberId: other },
    { members: [] },
    { members: [{ ...roster.members[0], isCurrent: false }] },
    { members: [...roster.members, { ...roster.members[0] }] },
    { members: [...roster.members, { ...roster.members[0], id: other }] },
    { members: [{ ...roster.members[0], canRemove: true }] },
  ])('rejects malformed or mismatched member attestation %#', async (patch) => {
    const { attempt } = setup(jest.fn(async () => Response.json({ ...roster, ...patch })));
    await expect(getActorBoundMemberManagement(attempt)).rejects.toBeDefined();
  });
  it('does not dispatch after exact authority retires while native credentials wait', async () => {
    const cookie = deferred<string>();
    const fetcher = jest.fn(async () => Response.json(roster));
    const { attempt, retire } = setup(fetcher, () => cookie.promise);
    const pending = getActorBoundMemberManagement(attempt);
    retire();
    cookie.resolve('retired=fixture');
    await expect(pending).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([401, 403, 404, 200])(
    'retired response %i never decodes original body',
    async (status) => {
      const held = deferred<Response>();
      const fetcher = jest.fn(() => held.promise);
      const { attempt, retire } = setup(fetcher);
      const pending = getActorBoundMemberManagement(attempt);
      await new Promise((r) => setTimeout(r, 0));
      expect(fetcher).toHaveBeenCalledTimes(1);
      retire();
      const response = Response.json(roster, { status });
      const json = jest.spyOn(response, 'json');
      held.resolve(response);
      if (status === 200) await expect(pending).rejects.toBeDefined();
      else await expect(pending).rejects.toMatchObject({ status });
      expect(json).not.toHaveBeenCalled();
    }
  );
});

it('normalizes only validated UUID wire spelling and refuses duplicate identity casing', async () => {
  const upper = {
    ...roster,
    workspaceId: workspaceId.toUpperCase(),
    currentMemberId: memberId.toUpperCase(),
    members: [{ ...roster.members[0]!, id: memberId.toUpperCase() }],
  };
  const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(upper)
  );
  const { attempt } = setup(fetcher);
  await expect(
    getActorBoundMemberManagement({
      ...attempt,
      workspaceId: workspaceId.toUpperCase(),
      expectedMemberId: memberId.toUpperCase(),
    })
  ).resolves.toEqual(upper);
  expect(String(fetcher.mock.calls[0]?.[0])).toContain(workspaceId);
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('X-Expected-Member-Id')).toBe(
    memberId
  );
  const duplicated = setup(
    jest.fn(async () =>
      Response.json({
        ...roster,
        members: [
          ...roster.members,
          { ...roster.members[0]!, id: memberId.toUpperCase(), isCurrent: false },
        ],
      })
    )
  );
  await expect(getActorBoundMemberManagement(duplicated.attempt)).rejects.toMatchObject({
    name: 'MemberManagementScopeMismatch',
  });
});
