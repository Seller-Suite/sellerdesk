import { ConversationDetail } from '@/inbox/received/conversationDetail';
import type { InboxScope, MarkReadRequest } from '@/inbox/received/types';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import { createApiClient, type ApiClient } from '@repo/api-client';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';
import { Platform } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_ID = uuid(7001);

let mockFake = createFakeInbox();
let mockTransport: ApiClient | undefined;
let mockQueryClient: QueryClient;
const mockButtons = new Map<string, () => void>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      if (props.label && props.onPress) mockButtons.set(props.label, props.onPress as () => void);
      return React.createElement(actual.Button, props);
    },
  };
});
// What the mounted screen handed to the mark-read hook, kept so a test can call it after the thread is gone.
const mockCaptured: {
  isCurrent?: (request: MarkReadRequest) => boolean;
  mutate?: (request: MarkReadRequest, options?: { onError?: (error: Error) => void }) => void;
  requests: MarkReadRequest[];
} = { requests: [] };

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockTransport ?? mockFake.client,
}));
jest.mock('@/inbox/received/hooks', () => {
  const actual = jest.requireActual('@/inbox/received/hooks');
  const react = jest.requireActual('react');
  return {
    ...actual,
    useMarkConversationRead: (
      scope: unknown,
      conversationId: string,
      isCurrent: (request: MarkReadRequest) => boolean
    ) => {
      const mutation = actual.useMarkConversationRead(scope, conversationId, isCurrent);
      mockCaptured.isCurrent = isCurrent;
      const mutate = mutation.mutate;
      const recorded = react.useCallback(
        (request: MarkReadRequest, options?: never) => {
          mockCaptured.requests.push(request);
          mockCaptured.mutate = recorded;
          return mutate(request, options);
        },
        [mutate]
      );
      mockCaptured.mutate = recorded;
      return { ...mutation, mutate: recorded };
    },
  };
});

function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(() => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { gcTime: Infinity },
      },
    });
    mockQueryClient = queryClient;
    return queryClient;
  });
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <ToastProvider>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </ToastProvider>
    </ThemeModeProvider>
  );
}

// Mounts one thread under an open visit over a conversation with one unread message.
async function mountThread() {
  const item = buildConversation(1, { unreadCount: 1 });
  mockFake.addConversation(WORKSPACE_ID, { item, messages: [buildMessage(1, item.id)] });
  const visit = createInboxVisit();
  visit.activate();
  const release = mockFake.hold('read');
  const scope: InboxScope = {
    userId: 'user-seller-1',
    workspaceId: WORKSPACE_ID,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: true,
    memberId: uuid(900),
    commandOpening: { isCurrent: () => true, signal: new AbortController().signal },
  };
  const view = await render(
    <InboxVisitProvider visit={visit}>
      <ConversationDetail
        conversationId={item.id}
        onThreadGone={jest.fn()}
        scope={scope}
        isOpeningCurrent={() => true}
      />
    </InboxVisitProvider>,
    { wrapper: Wrapper }
  );
  await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
  return { ...view, visit, item, release };
}

beforeEach(() => {
  mockFake = createFakeInbox();
  mockTransport = undefined;
  mockButtons.clear();
  mockCaptured.requests = [];
  mockCaptured.isCurrent = undefined;
  mockCaptured.mutate = undefined;
  setAppState('active');
  onlineManager.setOnline(true);
});

describe('ConversationDetail thread registration', () => {
  it('registers the thread before it reads, so the first read carries a live generation', async () => {
    const { release } = await mountThread();
    const [request] = mockCaptured.requests;
    expect(request).toEqual({ throughMessageId: uuid(1001), generation: expect.any(Object) });
    expect(mockCaptured.isCurrent!(request!)).toBe(true);
    await act(async () => release());
  });

  it('answers false for another generation, a retired visit, a refused visit or a background app', async () => {
    const { visit, release } = await mountThread();
    const request = mockCaptured.requests[0]!;
    expect(mockCaptured.isCurrent!({ ...request, generation: {} })).toBe(false);
    expect(mockCaptured.isCurrent!({ ...request, generation: {} })).toBe(false);

    setAppState('background');
    expect(mockCaptured.isCurrent!(request)).toBe(false);
    setAppState('active');
    expect(mockCaptured.isCurrent!(request)).toBe(true);

    visit.retire();
    expect(mockCaptured.isCurrent!(request)).toBe(false);
    visit.activate();
    visit.latchDenied();
    expect(mockCaptured.isCurrent!(request)).toBe(false);
    await act(async () => release());
  });

  it('retires the registration on unmount, so a callback kept from the thread sends nothing', async () => {
    const { unmount, release } = await mountThread();
    const request = mockCaptured.requests[0]!;
    const keptMutate = mockCaptured.mutate!;
    const keptIsCurrent = mockCaptured.isCurrent!;
    expect(keptIsCurrent(request)).toBe(true);

    await unmount();
    await act(async () => release());

    expect(keptIsCurrent(request)).toBe(false);
    // The cache still holds the thread's earlier reads, so only the retired registration stops this read.
    await act(async () => {
      keptMutate(request);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mockFake.callsOf('read')).toHaveLength(1);
  });

  it('shows the thread only after a fresh read, and nothing marks read from a failed one', async () => {
    const item = buildConversation(1, { unreadCount: 1 });
    mockFake.addConversation(WORKSPACE_ID, { item, messages: [buildMessage(1, item.id)] });
    mockFake.failNext('timeline', 1, 500, 'internal_error');
    const visit = createInboxVisit();
    visit.activate();
    await render(
      <InboxVisitProvider visit={visit}>
        <ConversationDetail
          conversationId={item.id}
          onThreadGone={jest.fn()}
          scope={{
            userId: 'user-seller-1',
            workspaceId: WORKSPACE_ID,
            visitId: visit.id,
            timezone: 'Asia/Kolkata',
            canMarkRead: true,
            memberId: uuid(900),
          }}
        />
      </InboxVisitProvider>,
      { wrapper: Wrapper }
    );
    expect(await screen.findByText('Could not load messages.')).toBeTruthy();
    expect(mockCaptured.requests).toHaveLength(0);
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });
});

/** Real native detail with a selected child opening, independent of the web lifecycle. */
async function mountSelectedThread(messages: number, failTimeline = false) {
  expect(Platform.OS).not.toBe('web');
  const item = buildConversation(1, { unreadCount: 0, needsAction: false });
  mockFake.addConversation(WORKSPACE_ID, {
    item,
    messages: Array.from({ length: messages }, (_, i) => buildMessage(i + 1, item.id)),
  });
  if (failTimeline) mockFake.failNext('timeline', 1, 500, 'internal_error');
  const visit = createInboxVisit();
  visit.activate();
  const selection = new AbortController();
  const parent = new AbortController();
  const scope: InboxScope = {
    userId: 'user-seller-1',
    workspaceId: WORKSPACE_ID,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: true,
    memberId: uuid(900),
    commandOpening: { isCurrent: () => !parent.signal.aborted, signal: parent.signal },
  };
  const view = await render(
    <InboxVisitProvider visit={visit}>
      <ConversationDetail
        conversationId={item.id}
        onThreadGone={jest.fn()}
        scope={scope}
        openingSignal={selection.signal}
        isOpeningCurrent={() => !selection.signal.aborted}
      />
    </InboxVisitProvider>,
    { wrapper: Wrapper }
  );
  return { ...view, item, visit, selection };
}

it.each([
  [true, 'Try again', 1],
  [false, 'Load earlier messages', 31],
])(
  'refuses retained native detail controls after child retirement (failed=%s)',
  async (failed, button, messages) => {
    const view = await mountSelectedThread(messages, failed);
    await screen.findByRole('button', { name: button });
    const kept = mockButtons.get(button)!;
    const detail = mockFake.callsOf('detail').length;
    const timeline = mockFake.callsOf('timeline').length;
    // Selection retirement is synchronous, before React commits the new pane.
    await act(async () => {
      view.selection.abort();
      kept();
    });
    await view.unmount();
    await act(async () => kept());
    expect(mockFake.callsOf('detail')).toHaveLength(detail);
    expect(mockFake.callsOf('timeline')).toHaveLength(timeline);
  }
);

it.each([true, false])(
  'vetoes an old native Resolve during real deferred cookie lookup (status changed=%s)',
  async (changed) => {
    let holdNext = false;
    let resolveCookie: ((value: string) => void) | undefined;
    const getCookie = jest.fn(() => {
      if (!holdNext) return 'session=synthetic';
      holdNext = false;
      return new Promise<string>((resolve) => {
        resolveCookie = resolve;
      });
    });
    const baseFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const parts = url.pathname.split('/').filter(Boolean);
      const conversationId = parts[5]!;
      const param = { workspaceId: WORKSPACE_ID, conversationId };
      const member = new Headers(init?.headers).get('X-Expected-Member-Id')!;
      const options = { headers: { 'X-Expected-Member-Id': member } };
      const thread =
        mockFake.client.api.workspaces[':workspaceId'].inbox.conversations[':conversationId'];
      const result =
        parts[6] === 'timeline'
          ? await thread.timeline.$get(
              { param, query: { limit: url.searchParams.get('limit') ?? '30' } },
              options
            )
          : parts[6] === 'status'
            ? await thread.status.$post({ param, json: JSON.parse(String(init?.body)) }, options)
            : await thread.$get({ param }, options);
      return new Response(JSON.stringify(await result.json()), { status: result.status });
    });
    mockTransport = createApiClient('http://api.test', {
      fetch: baseFetch,
      auth: { usesBrowserCookies: false, getCookie },
    });
    await mountSelectedThread(1);
    await screen.findByRole('button', { name: 'Resolve' });
    holdNext = true;
    await fireEvent.press(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(resolveCookie).toBeDefined());
    expect(mockFake.callsOf('status')).toHaveLength(0);

    const detail = mockQueryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes('conversation'))!;
    await act(async () => {
      const state = mockQueryClient.getQueryState(detail.queryKey)!;
      // A structurally equal update with the same clock timestamp is still a new read generation.
      mockQueryClient.setQueryData(
        detail.queryKey,
        (data: object) => (changed ? { ...data, status: 'resolved' } : data),
        {
          updatedAt: state.dataUpdatedAt,
        }
      );
    });
    const freshLabel = changed ? 'Reopen' : 'Resolve';
    await screen.findByRole('button', { name: freshLabel });
    await act(async () => resolveCookie!('session=synthetic'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: freshLabel })).not.toBeDisabled()
    );
    expect(mockFake.callsOf('status')).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: freshLabel }));
    await waitFor(() => expect(mockFake.callsOf('status')).toHaveLength(1));
    expect(mockFake.callsOf('status')[0]).toMatchObject({ status: changed ? 'open' : 'resolved' });
  }
);

it('latches a real body-stripped late native 404 on the same identity after child retirement', async () => {
  let resolveDetail: ((value: Response) => void) | undefined;
  const baseFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const parts = url.pathname.split('/').filter(Boolean);
    const param = { workspaceId: WORKSPACE_ID, conversationId: parts[5]! };
    const thread =
      mockFake.client.api.workspaces[':workspaceId'].inbox.conversations[':conversationId'];
    if (parts[6] === 'timeline') {
      const result = await thread.timeline.$get(
        { param, query: { limit: '30' } },
        {
          headers: {
            'X-Expected-Member-Id': new Headers(init?.headers).get('X-Expected-Member-Id')!,
          },
        }
      );
      return new Response(JSON.stringify(await result.json()), { status: result.status });
    }
    return new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
  });
  mockTransport = createApiClient('http://api.test', {
    fetch: baseFetch,
    auth: { usesBrowserCookies: false, getCookie: () => 'session=synthetic' },
  });
  const view = await mountSelectedThread(1);
  await waitFor(() => expect(resolveDetail).toBeDefined());
  await act(async () => view.selection.abort());
  await act(async () =>
    resolveDetail!(
      new Response(
        JSON.stringify({ error: { code: 'workspace_not_found', message: 'Private refusal' } }),
        { status: 404 }
      )
    )
  );
  await waitFor(() => expect(view.visit.isDenied()).toBe(true));
});
