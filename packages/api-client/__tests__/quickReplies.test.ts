import {
  createQuickReplyReadClient,
  listQuickReplies,
  QuickReplyReadRetired,
} from '../src/quickReplies';

const workspaceId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const memberId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5e';
const userId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const sessionId = '58a1d2c3-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const permissions = ['inbox.read'] as const;
const item = {
  id: memberId,
  shortcut: 'hours',
  body: 'Saved reply',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
const fixture = {
  workspaceId,
  memberId,
  userId,
  sessionId,
  permissions,
  items: [item],
  nextCursor: null,
};

describe('quick reply guarded reader', () => {
  it('sends private search only in a body with exact actor preconditions', async () => {
    const fetchMock = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(fixture)
    );
    const client = createQuickReplyReadClient('https://api.test', { fetch: fetchMock });
    const attempt = {
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => true,
    };
    await expect(listQuickReplies(attempt, { search: 'private phrase' })).resolves.toEqual(fixture);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`https://api.test/api/workspaces/${workspaceId}/quick-replies/search`);
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedUserId: userId,
      expectedMemberId: memberId,
      expectedSessionId: sessionId,
      search: 'private phrase',
      limit: 50,
    });
  });

  it.each([
    { memberId: workspaceId },
    { userId: memberId },
    { workspaceId: userId },
    { sessionId: userId },
    { permissions: ['inbox.read', 'inbox.reply'] },
    { items: [{ ...item, approved: true }] },
  ])('does not accept a foreign or misrouted response %p', async (replacement) => {
    const client = createQuickReplyReadClient('https://api.test', {
      fetch: async () => Response.json({ ...fixture, ...replacement }),
    });
    await expect(
      listQuickReplies({
        client,
        workspaceId,
        memberId,
        userId,
        sessionId,
        permissions,
        isCurrent: () => true,
      })
    ).rejects.toThrow();
  });

  it('refuses an opening that retires while native credential acquisition is waiting', async () => {
    let current = true;
    let complete!: (value: string) => void;
    const getCookie = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          complete = resolve;
        })
    );
    const fetchMock = jest.fn(async () => Response.json(fixture));
    const client = createQuickReplyReadClient('https://api.test', {
      fetch: fetchMock,
      auth: { usesBrowserCookies: false, getCookie },
    });
    const pending = listQuickReplies({
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => current,
    });
    current = false;
    complete('fixture-session=synthetic');
    await expect(pending).rejects.toThrow(QuickReplyReadRetired);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps only a real late refusal status and never decodes its body', async () => {
    let current = true;
    let finish!: (value: Response) => void;
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const client = createQuickReplyReadClient('https://api.test', { fetch: fetchMock });
    const pending = listQuickReplies({
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => current,
    });
    current = false;
    const response = Response.json({ private: 'not read' }, { status: 403 });
    const json = jest.spyOn(response, 'json');
    finish(response);
    await expect(pending).rejects.toMatchObject({ status: 403 });
    expect(json).not.toHaveBeenCalled();
  });
});
