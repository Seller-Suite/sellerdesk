import { ConversationDetail } from '@/inbox/received/conversationDetail';
import type { InboxScope } from '@/inbox/received/types';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { type PropsWithChildren } from 'react';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const workspaceId = uuid(7000);
const userId = uuid(7001);
const sessionId = uuid(7002);
const memberId = uuid(900);
const customerId = uuid(7003);
const orderId = uuid(7004);
const mockPush = jest.fn();
let mockClient: unknown;
const mockButtons = new Map<string, () => void>();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockClient,
}));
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

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function mount({
  wide = false,
  linked = true,
  held,
  orders = true,
}: { wide?: boolean; linked?: boolean; held?: Promise<unknown>; orders?: boolean } = {}) {
  const fake = createFakeInbox();
  const item = buildConversation(1, {
    unreadCount: 0,
    customer: linked ? { id: customerId, displayName: 'Thread customer' } : null,
  });
  fake.addConversation(workspaceId, { item, messages: [buildMessage(1, item.id)] });
  const page = {
    workspaceId,
    userId,
    sessionId,
    memberId,
    conversationId: item.id,
    customer: {
      customerId,
      displayName: 'Masked profile',
      phoneLast4: '1234',
      channels: ['whatsapp'],
      customerSince: '2026-01-01T00:00:00.000Z',
      tags: ['Regular'],
      orders: orders
        ? {
            totalOrders: 1,
            totalSpentMinor: 10000,
            currency: 'INR',
            recent: [
              {
                orderId,
                orderNumber: 'SS-42',
                status: 'new',
                placedAt: '2026-01-01T00:00:00.000Z',
                totalMinor: 10000,
                currency: 'INR',
              },
            ],
          }
        : null,
    },
  };
  const read = jest.fn(async () => {
    await held;
    return Response.json(page);
  });
  Object.assign(fake.client.api.workspaces[':workspaceId'].inbox.conversations[':conversationId'], {
    'linked-customer': { $post: read },
  });
  mockClient = fake.client;
  const visit = createInboxVisit();
  visit.activate();
  const opening = new AbortController();
  const scope: InboxScope = {
    userId,
    sessionId,
    workspaceId,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: false,
    memberId,
    commandOpening: { signal: opening.signal, isCurrent: () => !opening.signal.aborted },
    permissionFingerprint: orders ? 'inbox.read,orders.read' : 'inbox.read',
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <ToastProvider>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ToastProvider>
      </ThemeModeProvider>
    );
  }
  const view = await render(
    <InboxVisitProvider visit={visit}>
      <ConversationDetail
        conversationId={item.id}
        scope={scope}
        wide={wide}
        onThreadGone={jest.fn()}
        isOpeningCurrent={() => !opening.signal.aborted}
      />
    </InboxVisitProvider>,
    { wrapper: Wrapper }
  );
  await screen.findByText('Message 1');
  return { view, read, visit, queryClient, scope, opening, page };
}

beforeEach(() => {
  mockPush.mockReset();
  mockButtons.clear();
  setAppState('active');
  onlineManager.setOnline(true);
});

describe('actual ConversationDetail linked customer panel', () => {
  it('opens wide after proof, collapses to one handle and reopens with fresh read', async () => {
    const { read } = await mount({ wide: true });
    await screen.findByText('Masked profile');
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Message 1')).toBeTruthy();
    const oldOrder = mockButtons.get('SS-42')!;
    await fireEvent.press(screen.getByLabelText('Collapse customer panel'));
    expect(screen.queryByText('Masked profile')).toBeNull();
    expect(screen.queryByLabelText('Collapse customer panel')).toBeNull();
    expect(screen.getByLabelText('Expand customer panel')).toBeTruthy();
    await act(async () => oldOrder());
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Expand customer panel'));
    await screen.findByText('Masked profile');
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => oldOrder());
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('SS-42'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/orders/[orderId]', params: { orderId } });
  });
  it('keeps narrow chat focused until opening, then Back closes profile and no more reads', async () => {
    const { read } = await mount({ orders: false });
    expect(read).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Customer details'));
    await screen.findByText('Masked profile');
    expect(screen.queryByText('Recent orders')).toBeNull();
    await fireEvent.press(screen.getByText('Back to conversation'));
    expect(screen.queryByText('Masked profile')).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Message 1')).toBeTruthy();
  });
  it('truthfully shows unlinked state without requesting a customer', async () => {
    const { read } = await mount({ linked: false, wide: true });
    await screen.findByText('No customer is linked to this conversation.');
    expect(read).not.toHaveBeenCalled();
  });
  it('discards a held answer after close; no private cache record', async () => {
    const held = deferred<void>();
    const { read, queryClient } = await mount({ wide: true, held: held.promise });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByLabelText('Collapse customer panel'));
    await act(async () => held.resolve());
    expect(screen.queryByText('Masked profile')).toBeNull();
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data)
      )
    ).not.toContain('Masked profile');
  });
  it('retained navigation is denied at the immediate detail refresh boundary', async () => {
    const { queryClient } = await mount({ wide: true });
    await screen.findByText('Masked profile');
    const oldOrder = mockButtons.get('SS-42')!;
    await act(async () => {
      const key = queryClient
        .getQueryCache()
        .getAll()
        .find((q) => q.queryKey.includes('conversation'))?.queryKey;
      expect(key).toBeTruthy();
      const pending = queryClient.invalidateQueries({ queryKey: key, exact: true });
      oldOrder();
      expect(mockPush).not.toHaveBeenCalled();
      await pending;
    });
  });
});
