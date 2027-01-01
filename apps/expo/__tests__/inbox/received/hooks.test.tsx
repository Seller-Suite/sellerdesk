import { inboxKeys, useMarkConversationRead } from '@/inbox/received/hooks';
import type { InboxScope, MarkReadRequest } from '@/inbox/received/types';
import {
  createInboxVisit,
  InboxVisitClosedError,
  InboxVisitProvider,
} from '@/inbox/received/visit';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_ID = uuid(7001);
const CONVERSATION_ID = uuid(1);

let mockFake = createFakeInbox();

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
}));

function buildScope(visitId: number): InboxScope {
  return {
    userId: 'user-seller-1',
    workspaceId: WORKSPACE_ID,
    visitId,
    timezone: 'Asia/Kolkata',
    canMarkRead: true,
    memberId: uuid(900),
    commandOpening: { isCurrent: () => true, signal: new AbortController().signal },
  };
}

const NEWEST = uuid(1001);

// What the screen has read and not yet marked: a settled detail with something unread and a timeline whose newest message is NEWEST.
function seedFreshReads(
  queryClient: QueryClient,
  scope: InboxScope,
  { newest = NEWEST, unreadCount = 1 }: { newest?: string; unreadCount?: number } = {}
) {
  queryClient.setQueryData(inboxKeys.conversation(scope, CONVERSATION_ID), {
    unreadCount,
    forcedUnread: false,
  } as never);
  queryClient.setQueryData(inboxKeys.timeline(scope, CONVERSATION_ID), {
    pages: [
      {
        items: [{ kind: 'message', message: buildMessage(1, CONVERSATION_ID, { id: newest }) }],
        cursor: null,
      },
    ],
    pageParams: [undefined],
  } as never);
}

// Mounts a hook under one open visit and a fresh query cache, and exposes the visit so a test can refuse or retire it.
async function setup(
  isCurrent: (request: MarkReadRequest) => boolean,
  { seed = true }: { seed?: boolean } = {}
) {
  const visit = createInboxVisit();
  visit.activate();
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false, gcTime: Infinity },
      queries: { gcTime: Infinity },
    },
  });
  const scope = buildScope(visit.id);
  if (seed) seedFreshReads(queryClient, scope);
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <InboxVisitProvider visit={visit}>{children}</InboxVisitProvider>
    </QueryClientProvider>
  );
  const hook = await renderHook(() => useMarkConversationRead(scope, CONVERSATION_ID, isCurrent), {
    wrapper,
  });
  return { visit, queryClient, scope, ...hook };
}

const request = (throughMessageId = NEWEST): MarkReadRequest => ({
  throughMessageId,
  generation: 1,
});

beforeEach(() => {
  onlineManager.setOnline(true);
  mockFake = createFakeInbox();
  mockFake.addConversation(WORKSPACE_ID, { item: buildConversation(1, { unreadCount: 1 }) });
});

describe('useMarkConversationRead retained callbacks', () => {
  it('sends the read when the thread is still current', async () => {
    const { result } = await setup(() => true);
    await act(async () => {
      await result.current.mutateAsync(request());
    });
    expect(mockFake.callsOf('read')).toEqual([
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        conversationId: CONVERSATION_ID,
        throughMessageId: uuid(1001),
      }),
    ]);
  });

  it('never sends a read from a callback kept after the thread stopped being current', async () => {
    let current = true;
    const { result } = await setup(() => current);
    const keptMutate = result.current.mutateAsync;
    current = false;
    await act(async () => {
      await expect(keptMutate(request())).rejects.toBeInstanceOf(InboxVisitClosedError);
    });
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('asks again at send time, not when the callback was created', async () => {
    const isCurrent = jest
      .fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const { result } = await setup(isCurrent);
    await act(async () => {
      await result.current.mutateAsync(request());
      await expect(result.current.mutateAsync(request(uuid(1002)))).rejects.toBeInstanceOf(
        InboxVisitClosedError
      );
    });
    expect(isCurrent).toHaveBeenCalledTimes(4);
    expect(isCurrent).toHaveBeenLastCalledWith(request(uuid(1002)));
    expect(mockFake.callsOf('read')).toHaveLength(1);
  });

  it('never sends a read once the visit is refused or retired', async () => {
    const refused = await setup(() => true);
    refused.visit.latchDenied();
    await act(async () => {
      await expect(refused.result.current.mutateAsync(request())).rejects.toBeInstanceOf(
        InboxVisitClosedError
      );
    });
    const retired = await setup(() => true);
    retired.visit.retire();
    await act(async () => {
      await expect(retired.result.current.mutateAsync(request())).rejects.toBeInstanceOf(
        InboxVisitClosedError
      );
    });
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('latches the visit on a real refusal and does not refresh anything afterwards', async () => {
    const { result, visit, queryClient } = await setup(() => true);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    mockFake.failNext('read', 1, 403, 'forbidden');
    await act(async () => {
      await expect(result.current.mutateAsync(request())).rejects.toThrow();
    });
    expect(visit.isDenied()).toBe(true);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('refreshes the list and the conversation after a successful read, but not on a closed visit', async () => {
    const open = await setup(() => true);
    const openInvalidate = jest.spyOn(open.queryClient, 'invalidateQueries');
    await act(async () => {
      await open.result.current.mutateAsync(request());
    });
    expect(openInvalidate).toHaveBeenCalledTimes(2);

    const closing = await setup(() => true);
    const closingInvalidate = jest.spyOn(closing.queryClient, 'invalidateQueries');
    const release = mockFake.hold('read');
    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      pending = closing.result.current.mutateAsync(request());
      pending.catch(() => undefined);
    });
    closing.visit.retire();
    await act(async () => {
      release();
      await pending.catch(() => undefined);
    });
    expect(closingInvalidate).not.toHaveBeenCalled();
  });
});

describe('useMarkConversationRead dispatch proof', () => {
  async function refuses(
    { result }: Awaited<ReturnType<typeof setup>>,
    asked: MarkReadRequest = request()
  ) {
    await act(async () => {
      await expect(result.current.mutateAsync(asked)).rejects.toBeInstanceOf(InboxVisitClosedError);
    });
    expect(mockFake.callsOf('read')).toHaveLength(0);
  }

  it('refuses when nothing was read and cached for the thread', async () => {
    await refuses(await setup(() => true, { seed: false }));
  });

  it('refuses a read through a message that is no longer the newest', async () => {
    const mounted = await setup(() => true);
    seedFreshReads(mounted.queryClient, mounted.scope, { newest: uuid(1005) });
    await refuses(mounted, request(NEWEST));
  });

  it('refuses when the cached detail shows nothing unread', async () => {
    const mounted = await setup(() => true);
    seedFreshReads(mounted.queryClient, mounted.scope, { unreadCount: 0 });
    await refuses(mounted);
  });

  it.each([
    ['detail', (scope: InboxScope) => inboxKeys.conversation(scope, CONVERSATION_ID)],
    ['timeline', (scope: InboxScope) => inboxKeys.timeline(scope, CONVERSATION_ID)],
  ])('refuses while the %s is refetching', async (_name, keyOf) => {
    const mounted = await setup(() => true);
    void mounted.queryClient
      .fetchQuery({
        queryKey: keyOf(mounted.scope),
        queryFn: () => new Promise(() => {}),
        staleTime: 0,
      })
      .catch(() => undefined);
    await act(async () => {});
    await refuses(mounted);
  });

  it.each([
    ['detail', (scope: InboxScope) => inboxKeys.conversation(scope, CONVERSATION_ID)],
    ['timeline', (scope: InboxScope) => inboxKeys.timeline(scope, CONVERSATION_ID)],
  ])(
    'refuses when the last refetch of the %s failed, even though data is still cached',
    async (_name, keyOf) => {
      const mounted = await setup(() => true);
      await mounted.queryClient
        .fetchQuery({
          queryKey: keyOf(mounted.scope),
          queryFn: () => Promise.reject(new Error('boom')),
          staleTime: 0,
          retry: false,
        })
        .catch(() => undefined);
      await refuses(mounted);
    }
  );

  it('fails at once while offline instead of queueing, and never replays when the network returns', async () => {
    const mounted = await setup(() => true);
    await act(async () => onlineManager.setOnline(false));
    await refuses(mounted);
    expect(mounted.result.current.isPaused).toBe(false);
    await act(async () => onlineManager.setOnline(true));
    await act(async () => {});
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('is never paused while offline, so a read issued before the outage cannot wait and fire later', async () => {
    const mounted = await setup(() => true);
    await act(async () => onlineManager.setOnline(false));
    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      pending = mounted.result.current.mutateAsync(request());
      pending.catch(() => undefined);
    });
    await act(async () => {
      await pending.catch(() => undefined);
    });
    expect(mounted.result.current.isPaused).toBe(false);
    await act(async () => onlineManager.setOnline(true));
    await act(async () => {});
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('refuses once the visit was retired, even with fresh cached reads', async () => {
    const mounted = await setup(() => true);
    mounted.visit.retire();
    await refuses(mounted);
  });
});
