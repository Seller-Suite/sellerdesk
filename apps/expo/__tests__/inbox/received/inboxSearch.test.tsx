import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { createApiClient, type ApiClient } from '@repo/api-client';
import { InboxHome } from '@/inbox/inboxHome';
import { INBOX_LIST_MAX_PAGES } from '@/inbox/filters/constants';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

let mockFake = createFakeInbox();
let mockTransport: ApiClient | undefined;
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
  onSearchDraftChange: (text: string) => void;
  onSearchSubmit: () => void;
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
  useApiClient: () => mockTransport ?? mockFake.client,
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

// Seeds three threads: two mention "blue" (the 28th and the 30th) and one does not (the 29th).
function seedThreeDays() {
  const rows = [
    ['Asha Rao', 'Blue kurta enquiry'],
    ['Bela Shah', 'Red saree size'],
    ['Chitra Nair', 'Blue shirt order'],
  ] as const;
  rows.forEach(([displayName, lastMessagePreview], index) =>
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(index + 1, {
        customer: { id: uuid(300 + index), displayName },
        sortAt: `2026-12-${28 + index}T10:00:00.000Z`,
        lastMessagePreview,
      }),
    })
  );
}

// Types into the search box without submitting.
async function typeSearch(text: string) {
  await fireEvent.changeText(screen.getByLabelText('Search conversations'), text);
}

// Types a term and presses Find.
async function findText(text: string) {
  await typeSearch(text);
  await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
}

// Waits until the fake server has seen this many private search reads.
async function searchCalls(count: number) {
  await waitFor(() => expect(mockFake.callsOf('search')).toHaveLength(count));
}

// Waits until the fake server has seen this many plain list reads.
async function listCalls(count: number) {
  await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(count));
}

// Opens the filter sheet, types the dates and presses Apply.
async function applyDates(from: string, to = '') {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await fireEvent.changeText(screen.getByLabelText('From date (included)'), from);
  await fireEvent.changeText(screen.getByLabelText('Before date (not included)'), to);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
}

// Waits long enough for any auto-submit timer to have fired, if there were one.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 600)));

beforeEach(() => {
  jest.clearAllMocks();
  mockListProps.length = 0;
  mockFake = createFakeInbox();
  mockTransport = undefined;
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
])('the private Inbox search on the %s route', (_layout, size) => {
  beforeEach(() => setWindow(size));

  it('reads nothing while typing, never auto-submits, and applies only on Find', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await typeSearch('blue');
    await typeSearch('blue k');
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(0);
    expect(mockFake.callsOf('list')).toHaveLength(1);
    expect(screen.getByText('Bela Shah')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await searchCalls(1);
    expect(mockFake.callsOf('search')[0]).toMatchObject({
      workspaceId: WORKSPACE_A,
      q: 'blue k',
      tab: 'all',
      limit: 30,
    });
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Bela Shah')).toBeNull());
    expect(screen.getByText('Showing results for your search.')).toBeOnTheScreen();
    // No plain list read ever carried the term.
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    expect(mockFake.callsOf('list')).toHaveLength(1);
  });

  it('applies the draft on Enter the same way as on Find, and re-submitting the same term reads nothing new', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await typeSearch('  blue  ');
    await fireEvent(screen.getByLabelText('Search conversations'), 'submitEditing');
    await searchCalls(1);
    expect(mockFake.callsOf('search')[0]).toMatchObject({ q: 'blue' });
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(1);
  });

  it('keeps the draft without reading while another is typed, and the old results stay until Find', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    await typeSearch('saree');
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(1);
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'saree' });
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
  });

  it('refuses a term that is too short or has a control character locally, with no read', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('ab');
    expect(
      await screen.findByText('Enter 3 to 100 characters, without control characters.')
    ).toBeOnTheScreen();
    await findText('abc\u0000');
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(0);
    expect(screen.getByText('Bela Shah')).toBeOnTheScreen();
    await typeSearch('abc');
    expect(screen.queryByText('Enter 3 to 100 characters, without control characters.')).toBeNull();
  });

  it('ANDs the search with the tab and the plain dates, and sends the cursor on later pages only', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    await applyDates('2026-12-29');
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'blue', from: '2026-12-29' });
    expect(mockFake.callsOf('search')[1].cursor).toBeUndefined();
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await searchCalls(3);
    expect(mockFake.callsOf('search')[2]).toMatchObject({
      q: 'blue',
      tab: 'unread',
      from: '2026-12-29',
    });
    expect(mockFake.callsOf('list')).toHaveLength(1);
  });

  it('clears back to the plain list, with the box emptied and no term sent', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    await waitFor(() => expect(screen.queryByText('Bela Shah')).toBeNull());

    await fireEvent.press(screen.getByRole('button', { name: 'Clear conversation search' }));
    await listCalls(2);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    expect(screen.getByLabelText('Search conversations').props.value).toBe('');
    expect(screen.queryByText('Showing results for your search.')).toBeNull();
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    expect(mockFake.callsOf('search')).toHaveLength(1);
  });

  it('shows an explicit no-results state for a search that matches nothing, and recovers on clear', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('zzz');
    expect(await screen.findByText('No matching conversations')).toBeOnTheScreen();
    expect(screen.getByText('Try a different name, number or message.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear conversation search' }));
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
  });

  it('shows a loading state, then an ordinary error that keeps the search and retries it by POST', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    mockFake.failNext('search', 1, 500, 'internal_error');
    await findText('blue');
    expect(await screen.findByText('Could not load conversations.')).toBeOnTheScreen();
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.queryByText('Bela Shah')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(mockFake.callsOf('search').at(-1)).toMatchObject({ q: 'blue' });
    expect(screen.getByText('Showing results for your search.')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(1);
  });

  it('shows the access-changed refusal on a 403 answered to a search, and sends nothing more', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    mockFake.failNext('search', 1, 403, 'forbidden');
    await findText('blue');
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Search conversations')).toBeNull();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    const calls = mockFake.calls.length;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await settle();
    expect(mockFake.calls).toHaveLength(calls);
  });

  it('latches the visit on a late 401 from a retired search read and shows nothing', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const release = mockFake.hold('search');
    await findText('blue');
    await searchCalls(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Clear conversation search' }));
    await listCalls(2);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();

    mockFake.failNext('search', 1, 401, 'unauthorized');
    await act(async () => release());
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Bela Shah')).toBeNull();
  });

  it('never shows a late answer from a retired search generation (A, B, A)', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    // The first read for "blue" is held while the seller searches "saree" and then "blue" again.
    const release = mockFake.hold('search');
    await findText('blue');
    await searchCalls(1);
    await findText('saree');
    await searchCalls(2);
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    await findText('blue');
    await searchCalls(3);
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Bela Shah')).toBeNull());

    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(9, {
        customer: { id: uuid(309), displayName: 'Late Arrival' },
        sortAt: '2026-12-30T12:00:00.000Z',
        lastMessagePreview: 'blue late',
      }),
    });
    await act(async () => release());
    expect(screen.queryByText('Late Arrival')).toBeNull();
    expect(mockFake.callsOf('search')).toHaveLength(3);
  });

  it('ignores row, refresh and search handlers kept from an earlier search generation', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;
    await findText('blue');
    await searchCalls(1);
    await findText('saree');
    await searchCalls(2);
    await findText('blue');
    await searchCalls(3);
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    const callsBefore = mockFake.calls.length;

    await act(async () => {
      retained.onOpen(uuid(3));
      retained.onRefresh();
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    expect(mockFake.calls).toHaveLength(callsBefore);

    const current = mockListProps.filter((props) => props.items.length === 2).at(-1)!;
    await act(async () => current.onOpen(uuid(3)));
    expect(await screen.findByTestId('conversation-detail')).toBeOnTheScreen();
  });

  it('hides the rows offline, then reads the same search again by POST and never revives the old pages', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();

    await act(async () => onlineManager.setOnline(false));
    expect(await screen.findAllByText(/offline/i)).not.toHaveLength(0);
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(mockFake.callsOf('search')).toHaveLength(1);

    const release = mockFake.hold('search');
    await act(async () => onlineManager.setOnline(true));
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'blue' });
    expect(screen.queryByText('Asha Rao')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(1);
  });

  it('refreshes an applied search by POST, never by a plain list read', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'blue' });
    expect(mockFake.callsOf('list')).toHaveLength(1);
  });

  it.each([
    ['user', () => (mockUserId = 'user-seller-2')],
    ['session', () => (mockSessionId = 'session-2')],
  ])(
    'carries neither the typed nor the applied search across a changed %s',
    async (_name, change) => {
      seedThreeDays();
      const view = await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await findText('blue');
      await searchCalls(1);
      await typeSearch('half typed');

      change();
      await view.rerender(<InboxHome />);
      await listCalls(2);
      expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
      expect(screen.getByLabelText('Search conversations').props.value).toBe('');
      expect(screen.queryByText('Showing results for your search.')).toBeNull();
      expect(mockFake.callsOf('search')).toHaveLength(1);
      for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    }
  );

  it('carries neither search across a different workspace, and sends nothing for the old one', async () => {
    seedThreeDays();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    const other = uuid(7002);
    mockFake.addConversation(other, {
      item: buildConversation(50, { customer: { id: uuid(350), displayName: 'Other Tenant' } }),
    });
    mockWorkspace = { id: other, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    await view.rerender(<InboxHome />);
    expect(await screen.findByText('Other Tenant')).toBeOnTheScreen();
    expect(screen.getByLabelText('Search conversations').props.value).toBe('');
    expect(mockFake.callsOf('search')).toHaveLength(1);
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ workspaceId: other });
  });

  it('does not let a late 403 to the old user deny the new one', async () => {
    seedThreeDays();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const release = mockFake.hold('search');
    await findText('blue');
    await searchCalls(1);
    mockUserId = 'user-seller-2';
    await view.rerender(<InboxHome />);
    await listCalls(2);
    mockFake.failNext('search', 1, 403, 'forbidden');
    await act(async () => release());
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
  });

  it('ignores a search handler kept from a mount retired by a changed user', async () => {
    seedThreeDays();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    const retained = mockListProps.at(-1) as unknown as {
      onSearchDraftChange: (text: string) => void;
      onSearchSubmit: () => void;
    };
    mockUserId = 'user-seller-2';
    await view.rerender(<InboxHome />);
    await listCalls(2);
    await act(async () => {
      retained.onSearchDraftChange('blue');
      retained.onSearchSubmit();
    });
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(0);
    expect(screen.getByLabelText('Search conversations').props.value).toBe('');
  });

  it('keeps a search draft and the applied search through a tab change, without a read from the draft', async () => {
    seedThreeDays();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await findText('blue');
    await searchCalls(1);
    await typeSearch('red');
    await fireEvent.press(screen.getByRole('tab', { name: /Needs Action/ }));
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'blue', tab: 'needs_action' });
    expect(screen.getByLabelText('Search conversations').props.value).toBe('red');
  });
});

describe.each([
  ['desktop', WIDE],
  ['narrow', NARROW],
])('the %s search page cap', (_layout, size) => {
  beforeEach(() => setWindow(size));

  it('pages a search by POST with a cursor, stops at the cap, and a new search starts at page one', async () => {
    mockFake = createFakeInbox({ pageSize: 1 });
    for (let n = 1; n <= INBOX_LIST_MAX_PAGES + 1; n += 1)
      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(n, {
          customer: { id: uuid(300 + n), displayName: `Customer ${n}` },
          sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
          lastMessagePreview: n === 1 ? 'unrelated' : 'blue thing',
        }),
      });
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText(`Customer ${INBOX_LIST_MAX_PAGES + 1}`);
    await findText('blue');
    await searchCalls(1);
    for (let page = 1; page < INBOX_LIST_MAX_PAGES; page += 1) {
      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      await searchCalls(page + 1);
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
    expect(mockFake.callsOf('search')).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(mockFake.callsOf('search')[1]).toMatchObject({ q: 'blue', cursor: '1' });
    expect(mockFake.callsOf('search')[0].cursor).toBeUndefined();
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');

    await findText('thing');
    await waitFor(() => expect(mockFake.callsOf('search').at(-1)).toMatchObject({ q: 'thing' }));
    expect(mockFake.callsOf('search').at(-1)?.cursor).toBeUndefined();
  });
});

describe.each([
  ['desktop', WIDE],
  ['narrow', NARROW],
])('the %s list reader against a server that repeats a cursor', (_layout, size) => {
  beforeEach(() => setWindow(size));

  // Seeds three "blue" threads served one per page, so a second page exists and its cursor is forced to repeat.
  function seedLoop(kind: 'list' | 'search') {
    mockFake = createFakeInbox({ pageSize: 1 });
    for (let n = 1; n <= 3; n += 1)
      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(n, {
          customer: { id: uuid(300 + n), displayName: `Customer ${n}` },
          sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
          lastMessagePreview: 'blue thing',
        }),
      });
    mockFake.forceCursor(kind, '1');
  }

  it.each(['list', 'search'] as const)(
    'stops %s paging at the repeated cursor: no more Load more, no cap message, and kept handlers read nothing',
    async (kind) => {
      seedLoop(kind);
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Customer 3');
      if (kind === 'search') {
        await findText('blue');
        await searchCalls(1);
        await screen.findByText('Customer 3');
      }
      const idle = mockListProps.filter((props) => props.hasMore && !props.loadingMore);
      const keptLoadMore = idle.at(-1)!.onLoadMore;

      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      await waitFor(() => expect(mockFake.callsOf(kind)).toHaveLength(2));
      expect(await screen.findByText('Customer 2')).toBeOnTheScreen();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
      expect(screen.queryByText(/Showing the most recent/)).toBeNull();

      await act(async () => {
        keptLoadMore();
        keptLoadMore();
      });
      await settle();
      expect(mockFake.callsOf(kind)).toHaveLength(2);
      expect(mockFake.callsOf(kind)[1]).toMatchObject({ cursor: '1' });
      // Only the right transport was used.
      expect(mockFake.callsOf(kind === 'list' ? 'search' : 'list')).toHaveLength(
        kind === 'list' ? 0 : 1
      );
    }
  );

  it('refreshes a repeated-cursor list by re-reading the pages it holds, and still never asks a third time', async () => {
    seedLoop('search');
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Customer 3');
    await findText('blue');
    await searchCalls(1);
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await searchCalls(2);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());

    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await searchCalls(4);
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(4);
    expect(mockFake.callsOf('search').map((call) => call.cursor)).toEqual([
      undefined,
      '1',
      undefined,
      '1',
    ]);
  });

  it('starts a new generation at page one and ignores a Load more handler kept from the old one', async () => {
    seedLoop('search');
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Customer 3');
    await findText('blue');
    await searchCalls(1);
    await screen.findByText('Customer 3');
    const idle = mockListProps.filter((props) => props.hasMore && !props.loadingMore);
    const keptLoadMore = idle.at(-1)!.onLoadMore;

    await findText('thing');
    await searchCalls(2);
    expect(mockFake.callsOf('search')[1]?.cursor).toBeUndefined();
    await act(async () => keptLoadMore());
    await settle();
    expect(mockFake.callsOf('search')).toHaveLength(2);
  });

  it.each(['list', 'search'] as const)(
    'latches the visit on a 403 for the second %s page and ignores every kept handler after it',
    async (kind) => {
      seedLoop(kind);
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Customer 3');
      if (kind === 'search') {
        await findText('blue');
        await searchCalls(1);
        await screen.findByText('Customer 3');
      }
      const idle = mockListProps.filter((props) => props.hasMore && !props.loadingMore);
      const keptLoadMore = idle.at(-1)!.onLoadMore;
      const keptOpen = idle.at(-1)!.onOpen;
      mockFake.failNext(kind, 1, 403, 'forbidden');
      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
      expect(screen.queryByText('Customer 3')).toBeNull();
      const calls = mockFake.calls.length;
      await act(async () => {
        keptLoadMore();
        keptOpen(uuid(3));
      });
      await settle();
      expect(mockFake.calls).toHaveLength(calls);
    }
  );
});

/** Real authenticated native client; only the isolated fake routes may receive requests. */
function nativeTransport({
  getCookie = () => 'session=synthetic',
  foreign = undefined,
}: {
  getCookie?: () => string | Promise<string>;
  foreign?: 'detail' | 'timeline';
} = {}) {
  expect(Platform.OS).not.toBe('web');
  const api = mockFake.client.api.workspaces[':workspaceId'];
  const baseFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const parts = url.pathname.split('/').filter(Boolean);
    const workspaceId = parts[2]!;
    const options = {
      headers: {
        'X-Expected-Member-Id': new Headers(init?.headers).get('X-Expected-Member-Id') ?? '',
      },
    };
    const query = Object.fromEntries(url.searchParams);
    const param = { workspaceId };
    if (parts[3] === 'write-capabilities') {
      const result = await api['write-capabilities'].$get({ param });
      return Response.json(await result.json(), { status: result.status });
    }
    if (parts[3] !== 'inbox') throw new Error('Unexpected synthetic request');
    if (parts[4] === 'channels') return Response.json({ workspaceId, items: [], cursor: null });
    if (parts[4] === 'search') {
      const result = await api.inbox.search.$post(
        { param, json: JSON.parse(String(init?.body)) },
        options
      );
      return Response.json(await result.json(), { status: result.status });
    }
    if (parts[4] !== 'conversations' || init?.method !== 'GET')
      throw new Error('Unexpected synthetic request');
    if (!parts[5]) {
      const result = await api.inbox.conversations.$get({ param, query }, options);
      return Response.json(await result.json(), { status: result.status });
    }
    const conversationId = parts[5];
    const thread = api.inbox.conversations[':conversationId'];
    const selected = { workspaceId, conversationId };
    const result =
      parts[6] === 'timeline'
        ? await thread.timeline.$get(
            {
              param: foreign === 'timeline' ? { workspaceId, conversationId: uuid(2) } : selected,
              query,
            },
            options
          )
        : await thread.$get(
            { param: foreign === 'detail' ? { workspaceId, conversationId: uuid(2) } : selected },
            options
          );
    return Response.json(await result.json(), { status: result.status });
  });
  mockTransport = createApiClient('https://api.invalid', {
    fetch: baseFetch,
    auth: { usesBrowserCookies: false, getCookie },
  });
  return baseFetch;
}

it('retires a native private search at an accepted replacement before held credentials can dispatch', async () => {
  seedThreeDays();
  let holdNext = false;
  let release: ((cookie: string) => void) | undefined;
  nativeTransport({
    getCookie: () => {
      if (!holdNext) return 'session=synthetic';
      holdNext = false;
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    },
  });
  await render(<InboxHome />, { wrapper: Wrapper });
  await screen.findByText('Chitra Nair');
  holdNext = true;
  await findText('blue');
  await waitFor(() => expect(release).toBeDefined());
  expect(mockFake.callsOf('search')).toHaveLength(0);
  await typeSearch('saree');
  const { onSearchSubmit } = mockListProps.at(-1)!;
  await act(async () => {
    onSearchSubmit();
    release!('session=synthetic');
    // Keep this accepted event in one mounted batch while the native cookie await resolves.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mockFake.callsOf('search').some((call) => call.q === 'blue')).toBe(false);
  });
  await screen.findByText('Bela Shah');
  expect(mockFake.callsOf('search')).toHaveLength(1);
  expect(mockFake.callsOf('search')[0]).toMatchObject({ q: 'saree' });
});

it('refuses a retained row callback immediately when an explicit search is accepted in the same event batch', async () => {
  seedThreeDays();
  await render(<InboxHome />, { wrapper: Wrapper });
  await screen.findByText('Chitra Nair');
  await typeSearch('saree');
  const { onOpen, onSearchSubmit } = mockListProps.at(-1)!;
  await act(async () => {
    onSearchSubmit();
    onOpen(uuid(1));
  });
  await screen.findByText('Bela Shah');
  expect(mockFake.callsOf('detail')).toHaveLength(0);
  expect(mockFake.callsOf('timeline')).toHaveLength(0);
});

it.each(['detail', 'timeline'] as const)(
  'keeps foreign %s content absent from the real selected native thread',
  async (foreign) => {
    mockWorkspace = { ...mockWorkspace!, permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(1, {
        unreadCount: 0,
        customer: { id: uuid(301), displayName: 'Selected customer' },
      }),
      messages: [buildMessage(1, uuid(1), { content: 'Selected private message' })],
    });
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(2, {
        unreadCount: 0,
        customer: { id: uuid(302), displayName: 'Foreign customer' },
      }),
      messages: [buildMessage(2, uuid(2), { content: 'Foreign private message' })],
    });
    setWindow(NARROW);
    nativeTransport({ foreign });
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByText('Selected customer'));
    expect(
      await screen.findByText(
        foreign === 'detail' ? 'Could not load this conversation.' : 'Could not load messages.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByText('Foreign private message')).toBeNull();
    expect(screen.queryByText('Selected private message')).toBeNull();
    expect(mockFake.callsOf('read')).toHaveLength(0);
  }
);
