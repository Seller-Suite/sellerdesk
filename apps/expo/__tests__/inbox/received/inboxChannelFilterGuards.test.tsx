import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { buildRosterChannel, withChannelRoster } from '../../utils/fakeChannelRoster';
import { buildConversation, createFakeInbox, setAppState, uuid } from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };
const WHATSAPP_CHANNEL = uuid(100);
const INSTAGRAM_CHANNEL = uuid(101);

let mockFake = createFakeInbox();
let mockRoster = withChannelRoster(mockFake, {});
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
  useApiClient: () => mockRoster.client,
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

// Two threads on the WhatsApp channel and one on the Instagram channel, on three different days.
function seedChannels() {
  const rows = [
    { n: 1, name: 'Asha Rao', channelId: WHATSAPP_CHANNEL, type: 'whatsapp' as const },
    { n: 2, name: 'Bela Shah', channelId: INSTAGRAM_CHANNEL, type: 'instagram' as const },
    { n: 3, name: 'Chitra Nair', channelId: WHATSAPP_CHANNEL, type: 'whatsapp' as const },
  ];
  for (const row of rows)
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(row.n, {
        channelId: row.channelId,
        channelType: row.type,
        customer: { id: uuid(300 + row.n), displayName: row.name },
        sortAt: `2026-12-${27 + row.n}T10:00:00.000Z`,
        lastMessagePreview: `Blue kurta ${row.name}`,
      }),
    });
}

// Opens the filter sheet and waits for the roster choices to be there.
async function openFilters() {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await screen.findByRole('radio', { name: 'All channels' });
}

// Chooses a channel in the open sheet and presses Apply.
async function applyChannel(name: RegExp) {
  await fireEvent.press(screen.getByRole('radio', { name }));
  await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
}

// Waits until the fake server has seen this many reads of one kind.
async function calls(kind: 'list' | 'search', count: number) {
  await waitFor(() => expect(mockFake.callsOf(kind)).toHaveLength(count));
}

// Waits long enough for any stray timer-driven read to have happened.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));

beforeEach(() => {
  jest.clearAllMocks();
  mockListProps.length = 0;
  mockFake = createFakeInbox();
  mockRoster = withChannelRoster(mockFake, {
    [WORKSPACE_A]: [
      buildRosterChannel(100, { displayName: 'Asha Boutique' }),
      buildRosterChannel(101, { type: 'instagram', displayName: 'Asha Insta' }),
    ],
  });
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
])(
  'the channel filter composed with search, cursors and identity on the %s route',
  (_layout, size) => {
    beforeEach(() => setWindow(size));

    it('never shows a late answer from a retired channel generation (A, B, A) and ignores kept handlers', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      const retained = mockListProps.filter((props) => props.items.length === 3).at(-1)!;

      // The read for channel A is held while the seller moves to B and back to A.
      const release = mockFake.hold('list');
      await openFilters();
      await applyChannel(/Asha Boutique/);
      await calls('list', 2);
      await openFilters();
      await applyChannel(/Asha Insta/);
      await calls('list', 3);
      expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
      await openFilters();
      await applyChannel(/Asha Boutique/);
      await calls('list', 4);
      expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
      await waitFor(() => expect(screen.queryByText('Bela Shah')).toBeNull());

      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(9, {
          channelId: WHATSAPP_CHANNEL,
          customer: { id: uuid(309), displayName: 'Late Arrival' },
          sortAt: '2026-12-31T12:00:00.000Z',
        }),
      });
      await act(async () => release());
      expect(screen.queryByText('Late Arrival')).toBeNull();
      expect(screen.getByText('Chitra Nair')).toBeOnTheScreen();

      // The handlers kept from the very first epoch read and open nothing, even though Chitra is drawn again.
      const callsBefore = mockFake.calls.length;
      await act(async () => {
        retained.onOpen(uuid(3));
        retained.onRefresh();
        retained.onLoadMore();
      });
      await settle();
      expect(screen.queryByTestId('conversation-detail')).toBeNull();
      expect(mockFake.calls).toHaveLength(callsBefore);
    });

    it('latches the visit on a late 401 from a retired channel read, and shows neither rows nor the roster', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      const release = mockFake.hold('list');
      await openFilters();
      await applyChannel(/Asha Insta/);
      await calls('list', 2);
      await openFilters();
      await fireEvent.press(screen.getByRole('button', { name: 'Reset filters' }));
      await calls('list', 3);
      expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();

      mockFake.failNext('list', 1, 401, 'unauthorized');
      await act(async () => release());
      expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
      expect(screen.queryByText('Asha Rao')).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
      const after = mockFake.calls.length + mockRoster.calls.length;
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      await settle();
      expect(mockFake.calls.length + mockRoster.calls.length).toBe(after);
    });

    it('keeps the channel and dates with a POST search, and clears the search without touching them', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
      await applyChannel(/Asha Boutique/);
      await calls('list', 2);
      await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'kurta');
      await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
      await calls('search', 1);
      expect(mockFake.callsOf('search')[0]).toMatchObject({
        q: 'kurta',
        channelId: WHATSAPP_CHANNEL,
        from: '2026-12-29',
      });
      await fireEvent.press(screen.getByRole('button', { name: 'Clear conversation search' }));
      await calls('list', 3);
      expect(mockFake.callsOf('list')[2]).toMatchObject({
        channelId: WHATSAPP_CHANNEL,
        from: '2026-12-29',
      });
      expect(mockFake.callsOf('list')[2]).not.toHaveProperty('q');
      for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
      for (const call of mockRoster.calls) expect(JSON.stringify(call)).not.toContain('kurta');
    });

    it('stops a channel-filtered search at a repeated cursor, never asking for the same cursor twice', async () => {
      mockFake = createFakeInbox({ pageSize: 1 });
      mockRoster = withChannelRoster(mockFake, {
        [WORKSPACE_A]: [buildRosterChannel(100, { displayName: 'Asha Boutique' })],
      });
      for (let n = 1; n <= 3; n += 1)
        mockFake.addConversation(WORKSPACE_A, {
          item: buildConversation(n, {
            channelId: WHATSAPP_CHANNEL,
            customer: { id: uuid(300 + n), displayName: `Customer ${n}` },
            sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
            lastMessagePreview: 'blue thing',
          }),
        });
      mockFake.forceCursor('search', '1');
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Customer 3');
      await openFilters();
      await applyChannel(/Asha Boutique/);
      await calls('list', 2);
      await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'blue');
      await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
      await calls('search', 1);
      await screen.findByText('Customer 3');
      const idle = mockListProps.filter((props) => props.hasMore && !props.loadingMore);
      const keptLoadMore = idle.at(-1)!.onLoadMore;

      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      await calls('search', 2);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
      await act(async () => {
        keptLoadMore();
        keptLoadMore();
      });
      await settle();
      expect(mockFake.callsOf('search')).toHaveLength(2);
      expect(mockFake.callsOf('search')[1]).toMatchObject({
        cursor: '1',
        channelId: WHATSAPP_CHANNEL,
      });
      expect(screen.queryByText(/Showing the most recent/)).toBeNull();
    });

    it.each([
      ['user', () => (mockUserId = 'user-seller-2')],
      ['session', () => (mockSessionId = 'session-2')],
    ])(
      'carries neither the applied channel nor the search across a changed %s, and reads the roster again',
      async (_name, change) => {
        seedChannels();
        const view = await render(<InboxHome />, { wrapper: Wrapper });
        await screen.findByText('Chitra Nair');
        await openFilters();
        await applyChannel(/Asha Insta/);
        await calls('list', 2);
        const rosterBefore = mockRoster.calls.length;

        change();
        await view.rerender(<InboxHome />);
        await calls('list', 3);
        expect(mockFake.callsOf('list')[2]).not.toHaveProperty('channelId');
        expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
        expect(screen.queryByText('Channel Asha Insta')).toBeNull();
        expect(screen.getByRole('button', { name: 'Filters' })).toBeOnTheScreen();
        await waitFor(() => expect(mockRoster.calls.length).toBeGreaterThan(rosterBefore));
      }
    );

    it('hides the rows and the roster offline, then reads again with the same channel and never revives old pages', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await applyChannel(/Asha Insta/);
      expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
      const before = mockFake.callsOf('list').length;

      await act(async () => onlineManager.setOnline(false));
      expect(await screen.findAllByText(/offline/i)).not.toHaveLength(0);
      expect(screen.queryByText('Bela Shah')).toBeNull();
      expect(mockFake.callsOf('list')).toHaveLength(before);

      const release = mockFake.hold('list');
      await act(async () => onlineManager.setOnline(true));
      await calls('list', before + 1);
      expect(mockFake.callsOf('list').at(-1)).toMatchObject({ channelId: INSTAGRAM_CHANNEL });
      expect(screen.queryByText('Bela Shah')).toBeNull();
      await act(async () => release());
      expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
      expect(screen.getByText('Channel Asha Insta')).toBeOnTheScreen();
    });
  }
);
