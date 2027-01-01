import type { ActorBoundTemplatePreviewAppType } from '@repo/api';
import type { TemplatePreviewResponse } from '@repo/contracts';
import { hc } from 'hono/client';
import { createAuthenticatedFetch } from '../src/authenticatedFetch';
import {
  listActorBoundTemplatePreview,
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
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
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
});
