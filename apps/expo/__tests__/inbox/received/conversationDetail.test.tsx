import { ConversationDetail } from '@/inbox/received/conversationDetail';
import type { InboxScope, MarkReadRequest } from '@/inbox/received/types';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_ID = uuid(7001);

let mockFake = createFakeInbox();
// What the mounted screen handed to the mark-read hook, kept so a test can call it after the thread is gone.
const mockCaptured: {
  isCurrent?: (request: MarkReadRequest) => boolean;
  mutate?: (request: MarkReadRequest, options?: { onError?: (error: Error) => void }) => void;
  requests: MarkReadRequest[];
} = { requests: [] };

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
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
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Infinity },
          mutations: { gcTime: Infinity },
        },
      })
  );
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
  const scope: InboxScope = {
    userId: 'user-seller-1',
    workspaceId: WORKSPACE_ID,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: true,
  };
  const view = await render(
    <InboxVisitProvider visit={visit}>
      <ConversationDetail conversationId={item.id} onThreadGone={jest.fn()} scope={scope} />
    </InboxVisitProvider>,
    { wrapper: Wrapper }
  );
  await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
  return { ...view, visit, item };
}

beforeEach(() => {
  mockFake = createFakeInbox();
  mockCaptured.requests = [];
  mockCaptured.isCurrent = undefined;
  mockCaptured.mutate = undefined;
  setAppState('active');
  onlineManager.setOnline(true);
});

describe('ConversationDetail thread registration', () => {
  it('registers the thread before it reads, so the first read carries a live generation', async () => {
    await mountThread();
    const [request] = mockCaptured.requests;
    expect(request).toEqual({ throughMessageId: uuid(1001), generation: expect.any(Number) });
    expect(request!.generation).toBeGreaterThan(0);
    expect(mockCaptured.isCurrent!(request!)).toBe(true);
  });

  it('answers false for another generation, a retired visit, a refused visit or a background app', async () => {
    const { visit } = await mountThread();
    const request = mockCaptured.requests[0]!;
    expect(mockCaptured.isCurrent!({ ...request, generation: request.generation + 1 })).toBe(false);
    expect(mockCaptured.isCurrent!({ ...request, generation: request.generation - 1 })).toBe(false);

    setAppState('background');
    expect(mockCaptured.isCurrent!(request)).toBe(false);
    setAppState('active');
    expect(mockCaptured.isCurrent!(request)).toBe(true);

    visit.retire();
    expect(mockCaptured.isCurrent!(request)).toBe(false);
    visit.activate();
    visit.latchDenied();
    expect(mockCaptured.isCurrent!(request)).toBe(false);
  });

  it('retires the registration on unmount, so a callback kept from the thread sends nothing', async () => {
    const { unmount } = await mountThread();
    const request = mockCaptured.requests[0]!;
    const keptMutate = mockCaptured.mutate!;
    const keptIsCurrent = mockCaptured.isCurrent!;
    expect(keptIsCurrent(request)).toBe(true);

    await unmount();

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
