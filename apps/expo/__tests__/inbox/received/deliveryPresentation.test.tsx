import { ConversationDetail } from '@/inbox/received/conversationDetail';
import { MessageBubble } from '@/inbox/received/messageBubble';
import type { InboxScope } from '@/inbox/received/types';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import type { InboxMessage, TimelineItem } from '@repo/contracts';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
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
let queryClient: QueryClient;

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
}));

function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <ToastProvider>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </ToastProvider>
    </ThemeModeProvider>
  );
}

beforeEach(() => {
  mockFake = createFakeInbox();
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  setAppState('active');
  onlineManager.setOnline(true);
});

afterEach(() => {
  queryClient.clear();
  jest.restoreAllMocks();
});

function outgoing(overrides: Partial<InboxMessage> = {}, n = 1, id = uuid(1)) {
  return buildMessage(n, id, { direction: 'outgoing', origin: 'seller', ...overrides });
}

function timelineEntry(message: InboxMessage): TimelineItem {
  return { kind: 'message', message };
}

const labelCases: [InboxMessage['deliveryStatus'], string][] = [
  ['pending', 'Pending'],
  ['sent', 'Sent'],
  ['delivered', 'Delivered'],
  ['read', 'Read'],
  ['failed', 'Not delivered'],
];

it.each(labelCases)(
  'renders explicit server delivery state %s as visible text',
  async (status, label) => {
    const message = outgoing({ deliveryStatus: status });
    await render(<MessageBubble entry={timelineEntry(message)} timeZone="Asia/Kolkata" />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText(label)).toBeVisible();
    if (status === 'failed') expect(screen.getByRole('alert')).toHaveTextContent(label);
    else expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(message.content)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  }
);

it.each([{ direction: 'incoming' as const }, { isPrivate: true }, { origin: 'customer' as const }])(
  'never shows provider delivery facts for non-provider content: %o',
  async (overrides) => {
    const message = outgoing({
      deliveryStatus: 'failed',
      sendAbandoned: true,
      partialDelivery: true,
      retryEligible: true,
      ...overrides,
    });
    await render(<MessageBubble entry={timelineEntry(message)} timeZone="Asia/Kolkata" />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText(message.content)).toBeVisible();
    expect(screen.queryByText('Not delivered')).toBeNull();
    expect(screen.queryByText('Partially delivered')).toBeNull();
    expect(screen.queryByText('Delivery unconfirmed')).toBeNull();
    expect(screen.queryByText(/Eligible for retry/)).toBeNull();
    if (message.isPrivate) expect(screen.getByText('Private note')).toBeVisible();
  }
);

it('does not infer an outgoing native echo delivery status from its origin', async () => {
  const entry = timelineEntry(outgoing({ origin: 'native_echo', deliveryStatus: null }));
  await render(<MessageBubble entry={entry} timeZone="Asia/Kolkata" />, { wrapper: Wrapper });
  expect(screen.getByText('Message 1')).toBeVisible();
  for (const [, label] of labelCases) expect(screen.queryByText(label)).toBeNull();
});

it('never attaches provider delivery labels to activity', async () => {
  const entry: TimelineItem = {
    kind: 'event',
    event: {
      id: uuid(2),
      eventType: 'synthetic',
      subjectType: 'conversation',
      subjectId: uuid(1),
      actorMemberId: null,
      occurredAt: '2026-12-30T10:00:00.000Z',
    },
  };
  await render(<MessageBubble entry={entry} timeZone="Asia/Kolkata" />, { wrapper: Wrapper });
  expect(screen.getByText(/Conversation activity/)).toBeVisible();
  for (const [, label] of labelCases) expect(screen.queryByText(label)).toBeNull();
});

it('shows both explicit partial and ambiguous warnings rather than an apparent complete delivery', async () => {
  const entry = timelineEntry(
    outgoing({
      deliveryStatus: 'read',
      partialDelivery: true,
      sendAbandoned: true,
      retryEligible: true,
    })
  );
  await render(<MessageBubble entry={entry} timeZone="Asia/Kolkata" />, { wrapper: Wrapper });
  expect(screen.getByText('Delivery unconfirmed')).toBeVisible();
  expect(screen.getByText('The first attempt may have gone through.')).toBeVisible();
  expect(screen.getByText('Partially delivered')).toBeVisible();
  expect(screen.queryByText('Read')).toBeNull();
  expect(screen.queryByText(/Eligible for retry/)).toBeNull();
});

it('uses recorded status only, never raw provider error codes', async () => {
  const message = outgoing({
    deliveryStatus: 'failed',
    deliveryError: { code: 'provider-secret-synthetic' },
    retryEligible: true,
  });
  await render(<MessageBubble entry={timelineEntry(message)} timeZone="Asia/Kolkata" />, {
    wrapper: Wrapper,
  });
  expect(screen.getByText('Not delivered')).toBeVisible();
  expect(screen.getByText('Eligible for retry · Retry not available here')).toBeVisible();
  expect(screen.queryByText(/provider-secret-synthetic/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['web', 'ios', 'android'] as const)(
  'shows actual timeline delivery facts on %s, updates on server read, and hides on offline without a send or retry',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const item = buildConversation(1, { unreadCount: 0, needsAction: false });
    const messages = [
      outgoing({ deliveryStatus: 'pending', sendAbandoned: true, retryEligible: true }, 1, item.id),
      outgoing({ deliveryStatus: 'sent', partialDelivery: true }, 2, item.id),
      outgoing({ deliveryStatus: 'pending' }, 3, item.id),
      buildMessage(4, item.id),
      outgoing({ isPrivate: true, deliveryStatus: null }, 5, item.id),
    ];
    mockFake.addConversation(WORKSPACE_ID, { item, messages });
    const visit = createInboxVisit();
    visit.activate();
    const controller = new AbortController();
    const scope: InboxScope = {
      userId: 'user-seller-1',
      workspaceId: WORKSPACE_ID,
      visitId: visit.id,
      timezone: 'Asia/Kolkata',
      canMarkRead: false,
      memberId: uuid(900),
      commandOpening: { isCurrent: () => !controller.signal.aborted, signal: controller.signal },
    };
    const mounted = await render(
      <InboxVisitProvider visit={visit}>
        <ConversationDetail
          scope={scope}
          conversationId={item.id}
          onThreadGone={jest.fn()}
          isOpeningCurrent={() => !controller.signal.aborted}
          openingSignal={controller.signal}
        />
      </InboxVisitProvider>,
      { wrapper: Wrapper }
    );
    const row = (message: InboxMessage) => within(screen.getByTestId(`message-${message.id}`));
    await screen.findByText('Delivery unconfirmed');
    expect(row(messages[0]!).getByText('The first attempt may have gone through.')).toBeVisible();
    expect(row(messages[0]!).queryByText('Pending')).toBeNull();
    expect(row(messages[1]!).getByText('Partially delivered')).toBeVisible();
    expect(row(messages[1]!).queryByText('Sent')).toBeNull();
    expect(row(messages[2]!).getByText('Pending')).toBeVisible();
    expect(row(messages[3]!).queryByText('Pending')).toBeNull();
    expect(row(messages[4]!).getByText('Private note')).toBeVisible();
    expect(screen.queryByRole('button', { name: /retry|send/i })).toBeNull();

    // Only the next server read, not a local timestamp or retry hint, can change the state.
    messages[0] = {
      ...messages[0]!,
      version: 2,
      sendAbandoned: false,
      retryEligible: false,
      deliveryStatus: 'delivered',
    };
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(row(messages[0]!).getByText('Delivered')).toBeVisible());
    expect(screen.queryByText('Delivery unconfirmed')).toBeNull();
    expect(screen.queryByText(/Eligible for retry/)).toBeNull();

    await act(async () => onlineManager.setOnline(false));
    await screen.findByText(/offline/);
    expect(screen.queryByText('Delivered')).toBeNull();
    expect(screen.queryByText('Partially delivered')).toBeNull();
    expect(mockFake.calls.length).toBeGreaterThan(0);
    expect(mockFake.calls.every(({ kind }) => kind === 'detail' || kind === 'timeline')).toBe(true);
    await mounted.unmount();
    onlineManager.setOnline(true);
  }
);
