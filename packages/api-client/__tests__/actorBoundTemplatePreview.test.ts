import type { ActorBoundTemplatePreviewAppType } from '@repo/api';
import type { TemplatePreviewResponse } from '@repo/contracts';
import { hc } from 'hono/client';
import { createAuthenticatedFetch } from '../src/authenticatedFetch';
import {
  listActorBoundTemplatePreview,
  TemplatePreviewRetired,
  type TemplatePreviewReadAttempt,
} from '../src/actorBoundTemplatePreview';
const uuid = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const base = {
  workspaceId: uuid(1),
  userId: uuid(2),
  sessionId: uuid(3),
  memberId: uuid(4),
  conversationId: uuid(5),
  channelId: uuid(6),
  permissions: ['inbox.read'] as const,
};
const page: TemplatePreviewResponse = {
  workspaceId: base.workspaceId,
  userId: base.userId,
  sessionId: base.sessionId,
  memberId: base.memberId,
  conversationId: base.conversationId,
  permissions: ['inbox.read'],
  channel: { id: base.channelId, type: 'whatsapp', status: 'connected' },
  items: [],
  cursor: null,
  languages: [],
  lastSyncedAt: null,
};
const template: TemplatePreviewResponse['items'][number] = {
  id: uuid(9),
  name: 'greeting',
  language: 'en',
  revision: '2027-01-01T00:00:00.000Z',
  category: null,
  headerText: null,
  bodyText: 'TEST-ONLY approved greeting',
  footerText: null,
  buttons: [],
  parameterCount: 0,
  sendable: true,
  unsupportedReason: null,
};
function setup(
  fetcher: typeof fetch,
  getCookie: () => string | Promise<string> = () => 'fixture=only'
) {
  let current = true;
  const client = hc<ActorBoundTemplatePreviewAppType>('http://api.test', {
    fetch: createAuthenticatedFetch({ usesBrowserCookies: false, getCookie }, fetcher),
  });
  const attempt: TemplatePreviewReadAttempt = { ...base, client, isCurrent: () => current };
  return {
    attempt,
    retire: () => {
      current = false;
    },
  };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((r, fail) => {
    resolve = r;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('strict read-only preview SDK, exact pending #227 transport guard', () => {
  it('uses body only, exact actor and channel, no-store and no legacy path', async () => {
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(page)
    );
    const { attempt } = setup(fetcher);
    expect(await listActorBoundTemplatePreview(attempt, { q: ' private text ' })).toEqual(page);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(new URL(String(url)).search).toBe('');
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${base.workspaceId}/inbox/channels/${base.channelId}/templates/preview`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toMatchObject({
      q: 'private text',
      expectedUserId: base.userId,
      expectedMemberId: base.memberId,
      expectedSessionId: base.sessionId,
      expectedConversationId: base.conversationId,
      expectedPermissions: ['inbox.read'],
    });
  });
  it.each(['workspaceId', 'userId', 'memberId', 'sessionId', 'conversationId'] as const)(
    'refuses a mismatched %s response',
    async (field) => {
      const { attempt } = setup(jest.fn(async () => Response.json({ ...page, [field]: uuid(8) })));
      await expect(listActorBoundTemplatePreview(attempt)).rejects.toThrow('mismatch');
    }
  );
  it('rejects unexpected provider-shaped channel fields rather than accepting them', async () => {
    const { attempt } = setup(
      jest.fn(async () =>
        Response.json({ ...page, channel: { ...page.channel, credential: 'must not escape' } })
      )
    );
    await expect(listActorBoundTemplatePreview(attempt)).rejects.toBeDefined();
  });
  it('never dispatches after same-opening authority retires during native credential retrieval', async () => {
    const cookie = deferred<string>();
    const fetcher = jest.fn(async () => Response.json(page));
    const { attempt, retire } = setup(fetcher, () => cookie.promise);
    const pending = listActorBoundTemplatePreview(attempt);
    retire();
    cookie.resolve('retired=fixture');
    await expect(pending).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves only actual late 403 status and never parses the private body', async () => {
    const transport = deferred<Response>();
    const fetcher = jest.fn(() => transport.promise);
    const { attempt, retire } = setup(fetcher);
    const pending = listActorBoundTemplatePreview(attempt);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetcher).toHaveBeenCalledTimes(1);
    retire();
    const response = Response.json({ private: 'must not decode' }, { status: 403 });
    const json = jest.spyOn(response, 'json');
    transport.resolve(response);
    await expect(pending).rejects.toMatchObject({ status: 403 });
    expect(json).not.toHaveBeenCalled();
  });

  it('sends an exact filtered page request and accepts only its new cursor', async () => {
    const next = { ...page, items: [template], cursor: 'next_cursor' };
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(next)
    );
    const { attempt } = setup(fetcher);
    expect(
      await listActorBoundTemplatePreview(attempt, {
        name: 'greeting',
        language: 'en',
        q: '  ',
        limit: 1,
        cursor: 'old_cursor',
      })
    ).toEqual(next);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(new URL(String(url)).search).toBe('');
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedUserId: base.userId,
      expectedMemberId: base.memberId,
      expectedSessionId: base.sessionId,
      expectedConversationId: base.conversationId,
      expectedPermissions: ['inbox.read'],
      name: 'greeting',
      language: 'en',
      limit: '1',
      cursor: 'old_cursor',
    });
  });

  it.each([
    { channel: { ...page.channel, id: uuid(8) } },
    { permissions: ['inbox.read', 'inbox.reply'] },
    { items: [template, { ...template, id: uuid(10) }] },
    { cursor: 'old_cursor' },
  ])('refuses a valid-shaped but mismatched channel, permission or page %p', async (patch) => {
    const { attempt } = setup(jest.fn(async () => Response.json({ ...page, ...patch })));
    await expect(
      listActorBoundTemplatePreview(attempt, { limit: 1, cursor: 'old_cursor' })
    ).rejects.toThrow('Template preview response mismatch.');
  });

  it('refuses duplicate approved-template IDs even within the requested page size', async () => {
    const { attempt } = setup(
      jest.fn(async () => Response.json({ ...page, items: [template, template] }))
    );
    await expect(listActorBoundTemplatePreview(attempt, { limit: 2 })).rejects.toThrow(
      'Template preview response mismatch.'
    );
  });

  it('does not acquire credentials or dispatch without current read permission or with an aborted signal', async () => {
    const getCookie = jest.fn(() => 'fixture=only');
    const fetcher = jest.fn(async () => Response.json(page));
    const { attempt } = setup(fetcher, getCookie);
    await expect(
      listActorBoundTemplatePreview({ ...attempt, permissions: ['inbox.reply'] })
    ).rejects.toThrow(TemplatePreviewRetired);
    const controller = new AbortController();
    controller.abort();
    await expect(listActorBoundTemplatePreview(attempt, {}, controller.signal)).rejects.toThrow(
      TemplatePreviewRetired
    );
    expect(getCookie).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('aborts while native credentials are held and never sends the private request', async () => {
    const controller = new AbortController();
    const started = deferred<void>();
    const cookie = deferred<string>();
    const fetcher = jest.fn(async () => Response.json(page));
    const { attempt } = setup(fetcher, () => {
      started.resolve(undefined);
      return cookie.promise;
    });
    const pending = expect(
      listActorBoundTemplatePreview(attempt, {}, controller.signal)
    ).rejects.toBeDefined();
    await started.promise;
    controller.abort();
    cookie.resolve('fixture=only');
    await pending;
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects an unexpected successful status before reading its body', async () => {
    const response = Response.json(page, { status: 201 });
    const json = jest.spyOn(response, 'json');
    const { attempt } = setup(jest.fn(async () => response));
    await expect(listActorBoundTemplatePreview(attempt)).rejects.toThrow(
      'Template preview response mismatch.'
    );
    expect(json).not.toHaveBeenCalled();
  });

  it('preserves a current API error and a current malformed response instead of a false page', async () => {
    const { attempt } = setup(
      jest.fn(async () =>
        Response.json(
          { error: { code: 'internal_error', message: 'Unavailable' } },
          { status: 500 }
        )
      )
    );
    await expect(listActorBoundTemplatePreview(attempt)).rejects.toMatchObject({
      status: 500,
      code: 'internal_error',
      message: 'Unavailable',
    });
    const error = new SyntaxError('Malformed response');
    const response = new Response('invalid JSON');
    jest.spyOn(response, 'json').mockRejectedValueOnce(error);
    const malformed = setup(jest.fn(async () => response));
    await expect(listActorBoundTemplatePreview(malformed.attempt)).rejects.toBe(error);
  });

  it('discards a late successful response before decoding if the opening retires', async () => {
    const started = deferred<void>();
    const transport = deferred<Response>();
    const { attempt, retire } = setup(
      jest.fn(() => {
        started.resolve(undefined);
        return transport.promise;
      })
    );
    const pending = expect(listActorBoundTemplatePreview(attempt)).rejects.toThrow(
      TemplatePreviewRetired
    );
    await started.promise;
    retire();
    const response = Response.json(page);
    const json = jest.spyOn(response, 'json');
    transport.resolve(response);
    await pending;
    expect(json).not.toHaveBeenCalled();
  });

  it.each([200, 403] as const)(
    'does not expose a %s body decoded after the opening retires',
    async (status) => {
      const started = deferred<void>();
      const body = deferred<unknown>();
      const response = Response.json(page, { status });
      jest.spyOn(response, 'json').mockImplementation(() => {
        started.resolve(undefined);
        return body.promise;
      });
      const { attempt, retire } = setup(jest.fn(async () => response));
      const result = listActorBoundTemplatePreview(attempt);
      const pending =
        status === 403
          ? expect(result).rejects.toMatchObject({
              status: 403,
              code: 'unknown_error',
              message: 'Request failed',
            })
          : expect(result).rejects.toThrow(TemplatePreviewRetired);
      await started.promise;
      retire();
      body.resolve(
        status === 403
          ? { error: { code: 'forbidden', message: 'TEST-ONLY private detail' } }
          : page
      );
      await pending;
    }
  );

  it('does not expose a decode error from a retired opening', async () => {
    const started = deferred<void>();
    const body = deferred<unknown>();
    const response = Response.json(page);
    jest.spyOn(response, 'json').mockImplementation(() => {
      started.resolve(undefined);
      return body.promise;
    });
    const { attempt, retire } = setup(jest.fn(async () => response));
    const pending = expect(listActorBoundTemplatePreview(attempt)).rejects.toThrow(
      TemplatePreviewRetired
    );
    await started.promise;
    retire();
    body.reject(new Error('TEST-ONLY private decode failure'));
    await pending;
  });
});
