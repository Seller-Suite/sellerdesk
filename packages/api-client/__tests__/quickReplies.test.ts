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

  it('accepts a valid next cursor and refuses invalid pagination without returning private rows', async () => {
    const goodClient = createQuickReplyReadClient('https://api.test', {
      fetch: async () => Response.json({ ...fixture, nextCursor: item.shortcut }),
    });
    const attempt = {
      client: goodClient,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => true,
    };
    expect(await listQuickReplies(attempt, { limit: 1, cursor: 'previous' })).toEqual({
      ...fixture,
      nextCursor: item.shortcut,
    });
    for (const [patch, filters] of [
      [{ items: [item, { ...item, id: userId, shortcut: 'shipping' }] }, { limit: 1 }],
      [{ items: [item, item] }, { limit: 2 }],
      [{ nextCursor: item.shortcut }, { limit: 2 }],
      [{ nextCursor: 'shipping' }, { limit: 1 }],
      [{}, { limit: 1, cursor: item.shortcut }],
    ] as const) {
      const client = createQuickReplyReadClient('https://api.test', {
        fetch: async () => Response.json({ ...fixture, ...patch }),
      });
      await expect(listQuickReplies({ ...attempt, client }, filters)).rejects.toThrow(
        'Quick reply response mismatch.'
      );
    }
  });

  it('does not acquire credentials or send a quick reply read without live scope and permission', async () => {
    const fetchMock = jest.fn(async () => Response.json(fixture));
    const getCookie = jest.fn(() => 'fixture=only');
    const client = createQuickReplyReadClient('https://api.test', {
      fetch: fetchMock,
      auth: { usesBrowserCookies: false, getCookie },
    });
    const attempt = {
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => true,
    };
    const controller = new AbortController();
    controller.abort();
    await expect(listQuickReplies(attempt, {}, controller.signal)).rejects.toThrow(
      QuickReplyReadRetired
    );
    await expect(listQuickReplies({ ...attempt, sessionId: '' })).rejects.toThrow(
      QuickReplyReadRetired
    );
    await expect(listQuickReplies({ ...attempt, permissions: ['inbox.reply'] })).rejects.toThrow(
      QuickReplyReadRetired
    );
    expect(getCookie).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unexpected successful status and preserves the current API error', async () => {
    const response = Response.json(fixture, { status: 201 });
    const json = jest.spyOn(response, 'json');
    const client = createQuickReplyReadClient('https://api.test', { fetch: async () => response });
    const attempt = {
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => true,
    };
    await expect(listQuickReplies(attempt)).rejects.toThrow('Quick reply response mismatch.');
    expect(json).not.toHaveBeenCalled();
    const failing = createQuickReplyReadClient('https://api.test', {
      fetch: async () =>
        Response.json(
          { error: { code: 'internal_error', message: 'Unavailable' } },
          { status: 500 }
        ),
    });
    await expect(listQuickReplies({ ...attempt, client: failing })).rejects.toMatchObject({
      status: 500,
      code: 'internal_error',
      message: 'Unavailable',
    });
    const broken = new Response('invalid JSON');
    const error = new SyntaxError('Malformed response');
    jest.spyOn(broken, 'json').mockRejectedValueOnce(error);
    const malformed = createQuickReplyReadClient('https://api.test', { fetch: async () => broken });
    await expect(listQuickReplies({ ...attempt, client: malformed })).rejects.toBe(error);
  });

  it('does not decode a successful reply from a retired opening', async () => {
    let current = true;
    let finish!: (value: Response) => void;
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const client = createQuickReplyReadClient('https://api.test', { fetch: fetchMock });
    const attempt = {
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => current,
    };
    const pending = expect(listQuickReplies(attempt)).rejects.toThrow(QuickReplyReadRetired);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    current = false;
    const response = Response.json(fixture);
    const json = jest.spyOn(response, 'json');
    finish(response);
    await pending;
    expect(json).not.toHaveBeenCalled();
  });

  it.each([200, 403] as const)(
    'withholds a %s response when the opening retires during decoding',
    async (status) => {
      let current = true;
      let start!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      let finish!: (value: unknown) => void;
      const body = new Promise<unknown>((resolve) => {
        finish = resolve;
      });
      const response = Response.json(fixture, { status });
      jest.spyOn(response, 'json').mockImplementation(() => {
        start();
        return body;
      });
      const client = createQuickReplyReadClient('https://api.test', {
        fetch: async () => response,
      });
      const result = listQuickReplies({
        client,
        workspaceId,
        memberId,
        userId,
        sessionId,
        permissions,
        isCurrent: () => current,
      });
      const pending =
        status === 403
          ? expect(result).rejects.toMatchObject({
              status: 403,
              code: 'unknown_error',
              message: 'Request failed',
            })
          : expect(result).rejects.toThrow(QuickReplyReadRetired);
      await started;
      current = false;
      finish(
        status === 403
          ? { error: { code: 'forbidden', message: 'TEST-ONLY private detail' } }
          : fixture
      );
      await pending;
    }
  );

  it('does not expose a failed body parse from a retired opening', async () => {
    let current = true;
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let fail!: (error: Error) => void;
    const body = new Promise<unknown>((_resolve, reject) => {
      fail = reject;
    });
    const response = Response.json(fixture);
    jest.spyOn(response, 'json').mockImplementation(() => {
      start();
      return body;
    });
    const client = createQuickReplyReadClient('https://api.test', { fetch: async () => response });
    const pending = expect(
      listQuickReplies({
        client,
        workspaceId,
        memberId,
        userId,
        sessionId,
        permissions,
        isCurrent: () => current,
      })
    ).rejects.toThrow(QuickReplyReadRetired);
    await started;
    current = false;
    fail(new Error('TEST-ONLY private decode failure'));
    await pending;
  });
});
