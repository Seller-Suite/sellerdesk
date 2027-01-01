import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { INBOX_LIST_MAX_PAGES } from '@/inbox/filters/constants';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { buildConversation, createFakeInbox, setAppState, uuid } from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

let mockFake = createFakeInbox();
let mockWorkspace: { id: string; timezone: string; permissions: string[] } | undefined;
let mockUserId = 'user-seller-1';
let mockSessionId = 'session-1';

const mockAuthority = createInboxAuthorityFixture({
  readSession: () => jest.requireMock('@/lib/authClient').authClient.useSession(),
  readWorkspace: () => jest.requireMock('@/shell/workspaceContext').useWorkspaceContext(),
  readClient: () => jest.requireMock('@repo/api-client').useApiClient(),
});
jest.mock('@/auth/rootSessionDispatch', () => ({
  useRootSessionDispatch: () => mockAuthority.root(),
}));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockAuthority.connection,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockAuthority.selectionProof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: mockUserId }, session: { id: mockSessionId, userId: mockUserId } },
      isPending: false,
      isRefetching: false,
      error: null,
    }),
  },
}));
jest.mock('@/shell/shellHeader', () => ({ ShellHeader: () => null }));
// Wraps the real conversation list and records the props of every render, so a test can keep an earlier render's handlers.
const mockListProps: {
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (conversationId: string) => void;
  onRefresh: () => void;
  items: { id: string }[];
}[] = [];
jest.mock('@/inbox/received/conversationList', () => {
  const react = jest.requireActual('react');
  const actual = jest.requireActual('@/inbox/received/conversationList');
  return {
    ConversationList: (props: (typeof mockListProps)[number]) => {
      mockListProps.push(props);
      return react.createElement(actual.ConversationList, props);
    },
  };
});
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useNavigation: () => mockAuthority.navigation,
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Switches the window size the layout reads, so one suite runs against the desktop and the narrow layout.
function setWindow(size: typeof WIDE) {
  Dimensions.set({ window: size, screen: size });
}

// Mounts the real route content under a fresh query cache that keeps nothing between tests.
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <ToastProvider>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </ToastProvider>
    </ThemeModeProvider>
  );
}

// Seeds three customer threads on three different days (UTC calendar dates 28, 29 and 30 December).
function seedThreeDays() {
  const names = ['Asha Rao', 'Bela Shah', 'Chitra Nair'];
  names.forEach((displayName, index) =>
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(index + 1, {
        customer: { id: uuid(300 + index), displayName },
        sortAt: `2026-12-${28 + index}T10:00:00.000Z`,
        lastMessagePreview: `Blue kurta ${displayName}`,
      }),
    })
  );
}

// Opens the filter sheet, types the dates and presses Apply.
async function applyDates(from: string, to = '') {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await fireEvent.changeText(screen.getByLabelText('From date (included)'), from);
  await fireEvent.changeText(screen.getByLabelText('Before date (not included)'), to);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
}

// Opens the sheet and resets every applied date.
async function resetDates() {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Reset filters' }));
}

// Waits until the fake server has seen this many list reads.
async function listCalls(count: number) {
  await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(count));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListProps.length = 0;
  mockFake = createFakeInbox();
  mockUserId = 'user-seller-1';
  mockSessionId = 'session-1';
  mockWorkspace = {
    id: WORKSPACE_A,
    timezone: 'Asia/Kolkata',
    permissions: ['inbox.read', 'inbox.reply'],
  };
  setAppState('active');
  onlineManager.setOnline(true);
});
afterEach(() => onlineManager.setOnline(true));
afterAll(() => setWindow(NARROW));

describe.each([
  ['desktop', WIDE],
  ['narrow', NARROW],
])('the date-only Inbox filter on the %s route', (_layout, size) => {
  beforeEach(() => setWindow(size));

  it('applies plain dates, keeps the tab, resets the cursor, and resets cleanly', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    expect(mockFake.callsOf('list')[0]).toMatchObject({
      workspaceId: WORKSPACE_A,
      limit: '30',
      tab: 'all',
    });
    expect(mockFake.callsOf('list')[0]).not.toHaveProperty('from');
    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await listCalls(2);

    await applyDates('2026-12-29', '2026-12-30');
    expect(screen.queryByText('Filter conversations')).toBeNull();
    await listCalls(3);
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({
      tab: 'unread',
      from: '2026-12-29',
      to: '2026-12-30',
    });
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('cursor');
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('q');
    // From is included and before is excluded, so only the 29th remains.
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Chitra Nair')).toBeNull());
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters, 1 active' })).toBeOnTheScreen();
    expect(screen.getByText('From 2026-12-29')).toBeOnTheScreen();
    expect(screen.getByText('Before 2026-12-30')).toBeOnTheScreen();

    await resetDates();
    await listCalls(4);
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ tab: 'unread' });
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('from');
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('to');
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Filters' })).toBeOnTheScreen();
  });

  it('sends no search term and no search read with the tabs or the dates while nothing is submitted', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    expect(screen.getByLabelText('Search conversations')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'blue kurta');

    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await listCalls(2);
    await applyDates('2026-12-29');
    await listCalls(3);
    await resetDates();
    await listCalls(4);
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    expect(mockFake.callsOf('search')).toHaveLength(0);
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
  });

  it('keeps the sheet open and sends nothing for dates that are not real or not in order', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const before = mockFake.callsOf('list').length;

    await applyDates('2026-02-30');
    expect(await screen.findByText('Enter a real date as YYYY-MM-DD.')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-03-01');
    await fireEvent.changeText(screen.getByLabelText('Before date (not included)'), '2026-03-01');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    expect(
      await screen.findByText('The before date must be later than the from date.')
    ).toBeOnTheScreen();
    expect(screen.getByText('Filter conversations')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(before);
  });

  it('offers the channel roster and dates only: no assignee, label or priority control or parameter', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await fireEvent.press(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.queryByText(/assign|label|priority|team/i)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    await listCalls(2);
    for (const call of mockFake.callsOf('list'))
      for (const key of ['channelId', 'assignee', 'assigneeId', 'label', 'labels', 'priority'])
        expect(call).not.toHaveProperty(key);
  });

  it('never shows a late answer from a retired filter generation (A, B, A)', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');

    // The first read for the dates A is held while the seller moves to B and back to the same dates A.
    const release = mockFake.hold('list');
    await applyDates('2026-12-29');
    await listCalls(2);
    await applyDates('2026-12-28', '2026-12-29');
    await listCalls(3);
    await applyDates('2026-12-29');
    await listCalls(4);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());

    // The held read is answered now, after a new matching conversation arrived; its rows belong to a retired generation.
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(9, {
        customer: { id: uuid(309), displayName: 'Late Arrival' },
        sortAt: '2026-12-29T12:00:00.000Z',
      }),
    });
    await act(async () => release());
    expect(screen.queryByText('Late Arrival')).toBeNull();
    expect(screen.getByText('Bela Shah')).toBeOnTheScreen();
    expect(screen.getByText('Chitra Nair')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(4);
  });

  it('latches the visit on a late 401 from a retired filter read and shows nothing', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');

    const release = mockFake.hold('list');
    await applyDates('2026-12-30');
    await listCalls(2);
    await resetDates();
    await listCalls(3);
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();

    mockFake.failNext('list', 1, 401, 'unauthorized');
    await act(async () => release());

    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
    const callsAfterRefusal = mockFake.calls.length;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(mockFake.calls).toHaveLength(callsAfterRefusal);
  });

  it('does not latch on a late 404 that is not a workspace refusal', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');

    const release = mockFake.hold('list');
    await applyDates('2026-12-30');
    await listCalls(2);
    await resetDates();
    await listCalls(3);
    mockFake.failNext('list', 1, 404, 'conversation_not_found');
    await act(async () => release());

    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
  });

  it('hides the rows offline, then reads again with the same dates and never revives the old pages', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await applyDates('2026-12-29', '2026-12-30');
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    const before = mockFake.callsOf('list').length;

    await act(async () => onlineManager.setOnline(false));
    expect(await screen.findAllByText(/offline/i)).not.toHaveLength(0);
    expect(screen.queryByText('Bela Shah')).toBeNull();
    expect(mockFake.callsOf('list')).toHaveLength(before);

    // The next read is held, so nothing from before the outage can fill the gap.
    const release = mockFake.hold('list');
    await act(async () => onlineManager.setOnline(true));
    await listCalls(before + 1);
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({
      from: '2026-12-29',
      to: '2026-12-30',
    });
    expect(screen.queryByText('Bela Shah')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Filters, 1 active' })).toBeOnTheScreen();
  });

  it('closing the sheet leaves the filter alone, and applying the same dates again reads nothing new', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await applyDates('2026-12-29');
    await listCalls(2);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Filters, 1 active' }));
    expect(screen.getByLabelText('From date (included)').props.value).toBe('2026-12-29');
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-30');
    await fireEvent.press(screen.getByRole('button', { name: 'Close filters' }));
    expect(screen.queryByText('Filter conversations')).toBeNull();
    expect(mockFake.callsOf('list')).toHaveLength(2);
    expect(screen.getByText('From 2026-12-29')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Filters, 1 active' }));
    expect(screen.getByLabelText('From date (included)').props.value).toBe('2026-12-29');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.queryByText('Filter conversations')).toBeNull();
    expect(mockFake.callsOf('list')).toHaveLength(2);
  });

  it('removes the open sheet when access is lost and sends no further read', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await fireEvent.press(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByText('Filter conversations')).toBeOnTheScreen();

    mockFake.failNext('list', 1, 403, 'forbidden');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Filter conversations')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply filters' })).toBeNull();
    expect(mockFake.callsOf('list')).toHaveLength(2);
  });

  it('keeps an ordinary server error recoverable, with the dates kept, and does not deny the visit', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    mockFake.failNext('list', 1, 500, 'internal_error');
    await applyDates('2026-12-29');

    expect(await screen.findByText('Could not load conversations.')).toBeOnTheScreen();
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.queryByText('Chitra Nair')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ from: '2026-12-29' });
    expect(screen.getByRole('button', { name: 'Filters, 1 active' })).toBeOnTheScreen();
  });

  it('latches on a late 401 from a read that was in flight before an outage on the same identity', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');

    const release = mockFake.hold('list');
    await applyDates('2026-12-29');
    await listCalls(2);
    await act(async () => onlineManager.setOnline(false));
    await act(async () => onlineManager.setOnline(true));
    await listCalls(3);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();

    mockFake.failNext('list', 1, 401, 'unauthorized');
    await act(async () => release());
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Bela Shah')).toBeNull();
  });

  it.each([
    ['user', () => (mockUserId = 'user-seller-2')],
    ['session', () => (mockSessionId = 'session-2')],
  ])('carries no applied filter across a changed %s', async (_name, change) => {
    seedThreeDays();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await applyDates('2026-12-29');
    await listCalls(2);
    expect(screen.getByRole('button', { name: 'Filters, 1 active' })).toBeOnTheScreen();

    change();
    await view.rerender(<InboxHome />);
    await listCalls(3);
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('from');
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Filters' })).toBeOnTheScreen();
    expect(screen.queryByText('From 2026-12-29')).toBeNull();
  });

  it.each([
    ['workspace', () => (mockWorkspace = { ...mockWorkspace!, id: uuid(7002) })],
    ['user', () => (mockUserId = 'user-seller-2')],
  ])('does not let a late 403 from the old %s deny the new one', async (_name, change) => {
    seedThreeDays();
    mockFake.addConversation(uuid(7002), {
      item: buildConversation(60, { customer: { id: uuid(360), displayName: 'New Scope' } }),
    });
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');

    const release = mockFake.hold('list');
    await applyDates('2026-12-29');
    await listCalls(2);
    change();
    await view.rerender(<InboxHome />);
    await listCalls(3);
    mockFake.failNext('list', 1, 403, 'forbidden');
    await act(async () => release());

    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters' })).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(3);
  });

  it('ignores a row handler kept from an earlier filter epoch, even after A, B, A shows the same row again', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;

    await applyDates('2026-12-29');
    await listCalls(2);
    await applyDates('2026-12-28', '2026-12-29');
    await listCalls(3);
    await applyDates('2026-12-29');
    await listCalls(4);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    const current = mockListProps.filter((props) => props.items.length === 2).at(-1)!;

    // The retained handler's epoch is gone, although Bela is drawn again; a row that is not drawn never opens either.
    await act(async () => {
      retained.onOpen(uuid(2));
      current.onOpen(uuid(1));
    });
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    expect(mockFake.callsOf('detail')).toHaveLength(0);

    await act(async () => current.onOpen(uuid(2)));
    expect(await screen.findByTestId('conversation-detail')).toBeOnTheScreen();
    expect(mockFake.callsOf('detail')).toHaveLength(1);
    expect(mockFake.callsOf('detail')[0]).toMatchObject({ conversationId: uuid(2) });
  });

  it('ignores a refresh handler kept from an earlier filter epoch', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;
    await applyDates('2026-12-29');
    await listCalls(2);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();

    await act(async () => retained.onRefresh());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(mockFake.callsOf('list')).toHaveLength(2);

    // The current handler still refreshes.
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await listCalls(3);
  });

  it.each([
    ['user', () => (mockUserId = 'user-seller-2')],
    ['session', () => (mockSessionId = 'session-2')],
  ])(
    'ignores a row and refresh handler kept from a mount retired by a changed %s',
    async (_name, change) => {
      seedThreeDays();
      const view = await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;

      change();
      await view.rerender(<InboxHome />);
      await listCalls(2);
      expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
      const callsBefore = mockFake.calls.length;

      await act(async () => {
        retained.onOpen(uuid(3));
        retained.onRefresh();
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(screen.queryByTestId('conversation-detail')).toBeNull();
      expect(mockFake.calls).toHaveLength(callsBefore);
    }
  );

  it('ignores a row and refresh handler once the visit is refused', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;

    mockFake.failNext('list', 1, 403, 'forbidden');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    const callsBefore = mockFake.calls.length;

    await act(async () => {
      retained.onOpen(uuid(3));
      retained.onRefresh();
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    expect(mockFake.calls).toHaveLength(callsBefore);
  });

  it('starts over for a different workspace and carries no filter across', async () => {
    seedThreeDays();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await applyDates('2026-12-29');
    await listCalls(2);

    const other = uuid(7002);
    mockFake.addConversation(other, {
      item: buildConversation(50, { customer: { id: uuid(350), displayName: 'Other Tenant' } }),
    });
    mockWorkspace = { id: other, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    await view.rerender(<InboxHome />);

    expect(await screen.findByText('Other Tenant')).toBeOnTheScreen();
    expect(screen.queryByText('Chitra Nair')).toBeNull();
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ workspaceId: other });
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('from');
    expect(screen.getByRole('button', { name: 'Filters' })).toBeOnTheScreen();
  });
});

describe.each([
  ['desktop', WIDE],
  ['narrow', NARROW],
])('the %s list page cap', (_layout, size) => {
  beforeEach(() => setWindow(size));

  // Seeds one more conversation than the cap allows pages for, served one conversation per page.
  function seedBeyondCap() {
    mockFake = createFakeInbox({ pageSize: 1 });
    for (let n = 1; n <= INBOX_LIST_MAX_PAGES + 1; n += 1)
      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(n, {
          customer: { id: uuid(300 + n), displayName: `Customer ${n}` },
          sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
        }),
      });
  }

  it('stops at the cap, says so, sends no further page, and a new filter starts fresh', async () => {
    seedBeyondCap();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText(`Customer ${INBOX_LIST_MAX_PAGES + 1}`);
    for (let page = 1; page < INBOX_LIST_MAX_PAGES; page += 1) {
      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      await listCalls(page + 1);
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
    expect(
      await screen.findByText(
        `Showing the most recent ${INBOX_LIST_MAX_PAGES} conversations. Search or narrow the dates to find older ones.`
      )
    ).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(screen.queryByText('Customer 1')).toBeNull();

    // A refresh re-reads the twenty pages already held and never asks for a twenty-first.
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await listCalls(INBOX_LIST_MAX_PAGES * 2);
    expect(
      mockFake.callsOf('list').filter((call) => call.cursor === String(INBOX_LIST_MAX_PAGES))
    ).toHaveLength(0);

    // A new filter is a new generation: it starts again at page one.
    await applyDates('2026-01-01');
    await waitFor(() =>
      expect(mockFake.callsOf('list').at(-1)).toMatchObject({ from: '2026-01-01' })
    );
    expect(mockFake.callsOf('list').at(-1)).not.toHaveProperty('cursor');
    expect(await screen.findByRole('button', { name: 'Load more' })).toBeOnTheScreen();
  });

  it('ignores the Load more handler kept from the page before the cap once the cap is reached', async () => {
    seedBeyondCap();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText(`Customer ${INBOX_LIST_MAX_PAGES + 1}`);
    for (let page = 1; page < INBOX_LIST_MAX_PAGES - 1; page += 1) {
      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      await listCalls(page + 1);
    }
    await listCalls(INBOX_LIST_MAX_PAGES - 1);
    await screen.findByRole('button', { name: 'Load more' });
    // This render holds 19 pages and still offers more, so its handler would ask for a 20th and then a 21st.
    const idle = mockListProps.filter((props) => props.hasMore && !props.loadingMore);
    const keptLoadMore = idle.at(-1)!.onLoadMore;

    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await listCalls(INBOX_LIST_MAX_PAGES);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());

    await act(async () => {
      keptLoadMore();
      keptLoadMore();
    });
    expect(mockFake.callsOf('list')).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(
      mockFake.callsOf('list').filter((call) => call.cursor === String(INBOX_LIST_MAX_PAGES))
    ).toHaveLength(0);
  });
});
