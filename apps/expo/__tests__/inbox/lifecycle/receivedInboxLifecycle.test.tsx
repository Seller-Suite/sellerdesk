import { InboxRefreshBoundary } from '@/inbox/lifecycle/inboxRefreshBoundary';
import type { InboxLifecyclePort, InboxLifecycleSnapshot } from '@/inbox/lifecycle/types';
import { inboxKeys } from '@/inbox/received/hooks';
import type { TimelinePage } from '@/inbox/received/types';
import { ReceivedInbox } from '@/inbox/received/receivedInbox';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
  type InfiniteData,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { buildRosterChannel, withChannelRoster } from '../../utils/fakeChannelRoster';
import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE = uuid(7001);

function fakeInbox() {
  const source = createFakeInbox({ pageSize: 1 });
  return {
    ...source,
    ...withChannelRoster(source, { [WORKSPACE]: [buildRosterChannel(100)] }),
    holdList: source.hold,
    failList: source.failNext,
  };
}
let mockFake = fakeInbox();

jest.mock('@/shell/shellHeader', () => ({ ShellHeader: () => null }));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

function createPort() {
  let value = { online: true, visible: true };
  const listeners = new Set<() => void>();
  const port: InboxLifecyclePort = {
    read: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    port,
    set(next: Partial<InboxLifecycleSnapshot>) {
      value = { ...value, ...next };
      listeners.forEach((listener) => listener());
    },
  };
}

async function mount() {
  const visit = createInboxVisit();
  visit.activate();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { port, set } = createPort();
  const scope = {
    userId: 'seller',
    workspaceId: WORKSPACE,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: false,
    memberId: uuid(900),
  };
  const result = await render(
    <QueryClientProvider client={queryClient}>
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <ToastProvider>
          <InboxVisitProvider visit={visit}>
            <InboxRefreshBoundary port={port} visit={visit}>
              <ReceivedInbox scope={scope} />
            </InboxRefreshBoundary>
          </InboxVisitProvider>
        </ToastProvider>
      </ThemeModeProvider>
    </QueryClientProvider>
  );
  return { ...result, visit, queryClient, set, scope };
}

beforeEach(() => {
  jest.useFakeTimers();
  onlineManager.setOnline(true);
  setAppState('active');
  const width = { width: 1280, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: width, screen: width });
  mockFake = fakeInbox();
  mockFake.addConversation(WORKSPACE, {
    item: buildConversation(1, {
      lastMessagePreview: 'First row',
      sortAt: '2026-12-30T11:00:00.000Z',
    }),
    messages: Array.from({ length: 31 }, (_, i) => buildMessage(i + 1, uuid(1))),
  });
  mockFake.addConversation(WORKSPACE, {
    item: buildConversation(2, {
      lastMessagePreview: 'Second row',
      sortAt: '2026-12-30T10:00:00.000Z',
    }),
  });
});
afterEach(() => jest.useRealTimers());

it('refreshes current list, counts, roster and open thread page one, preserves unchanged cursor tails and stops hidden', async () => {
  const s = await mount();
  await screen.findByText('First row');
  await waitFor(() => expect(mockFake.callsOf('channels')).toHaveLength(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Second row');
  await fireEvent.press(screen.getByRole('button', { name: /First row/ }));
  await screen.findByText('Message 31');
  await fireEvent.press(await screen.findByRole('button', { name: 'Load earlier messages' }));
  await waitFor(() => expect(mockFake.callsOf('timeline')).toHaveLength(2));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull()
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  await waitFor(() => {
    expect(mockFake.callsOf('list')).toHaveLength(3);
    expect(mockFake.callsOf('timeline')).toHaveLength(3);
    expect(mockFake.callsOf('detail')).toHaveLength(2);
    expect(mockFake.callsOf('channels')).toHaveLength(2);
  });
  expect(mockFake.callsOf('list').at(-1)?.cursor).toBeUndefined();
  expect(mockFake.callsOf('timeline').at(-1)?.cursor).toBeUndefined();
  await screen.findByText('Second row');
  await waitFor(() =>
    expect(
      s.queryClient.getQueriesData<InfiniteData<TimelinePage>>({
        queryKey: inboxKeys.timeline(s.scope, uuid(1)),
      })[0]?.[1]?.pages
    ).toHaveLength(2)
  );
  await act(async () => {
    s.set({ visible: false });
    await jest.advanceTimersByTimeAsync(60_000);
  });
  expect(mockFake.callsOf('list')).toHaveLength(3);
  await act(async () => {
    s.set({ visible: true });
    await jest.advanceTimersByTimeAsync(1);
  });
  await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(4));
  await s.unmount();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(60_000);
  });
  expect(mockFake.callsOf('list')).toHaveLength(4);
  s.queryClient.clear();
});

it('does not dispatch while offline, clears private rows, keeps the local draft, and latches a late same-visit refusal', async () => {
  const s = await mount();
  await screen.findByText('First row');
  await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'draft text');
  const release = mockFake.holdList('list');
  mockFake.failList('list', 1, 403, 'forbidden');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
  await act(async () => {
    s.set({ online: false });
    await jest.advanceTimersByTimeAsync(40_000);
  });
  expect(screen.queryByText('First row')).toBeNull();
  expect(screen.getByLabelText('Search conversations')).toHaveProp('value', 'draft text');
  expect(mockFake.callsOf('list')).toHaveLength(2);
  await act(async () => {
    release();
    await Promise.resolve();
  });
  await act(async () => {
    s.set({ online: true });
    await jest.advanceTimersByTimeAsync(20_000);
  });
  await screen.findByTestId('inbox-access-changed');
  expect(mockFake.callsOf('list')).toHaveLength(2);
  await s.unmount();
  s.queryClient.clear();
});

it('polls the current explicitly applied search by POST, never refetching the retired list or submitting a newer draft', async () => {
  const s = await mount();
  await screen.findByText('First row');
  await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'First row');
  await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
  await waitFor(() => expect(mockFake.callsOf('search')).toHaveLength(1));
  await screen.findByText('First row');
  await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'Second row');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  await waitFor(() => expect(mockFake.callsOf('search')).toHaveLength(2));
  expect(mockFake.callsOf('search').at(-1)).toMatchObject({
    q: 'First row',
    workspaceId: WORKSPACE,
  });
  expect(mockFake.callsOf('list')).toHaveLength(1);
  expect(screen.getByLabelText('Search conversations')).toHaveProp('value', 'Second row');
  await s.unmount();
  s.queryClient.clear();
});
