import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
      data: {
        user: { id: 'user-seller-1' },
        session: { id: 'session-1', userId: 'user-seller-1' },
      },
      isPending: false,
      isRefetching: false,
      error: null,
    }),
  },
}));
jest.mock('@/shell/shellHeader', () => ({ ShellHeader: () => null }));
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

// Two threads on the WhatsApp channel and one on the Instagram channel; a third channel has no thread at all.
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

beforeEach(() => {
  jest.clearAllMocks();
  mockFake = createFakeInbox();
  mockRoster = withChannelRoster(mockFake, {
    [WORKSPACE_A]: [
      buildRosterChannel(100, { displayName: 'Asha Boutique' }),
      buildRosterChannel(101, { type: 'instagram', displayName: 'Asha Insta' }),
      buildRosterChannel(102, { displayName: 'Quiet Shop' }),
    ],
  });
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
])('the Inbox channel filter on the %s route', (_layout, size) => {
  beforeEach(() => setWindow(size));

  it('offers exactly the roster channels, including one with no conversations, read only from the roster', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(
      screen.getByRole('radio', { name: 'Quiet Shop, WhatsApp, Connected' })
    ).toBeOnTheScreen();
    expect(
      screen.getByRole('radio', { name: 'Asha Insta, Instagram, Connected' })
    ).toBeOnTheScreen();
    expect(mockRoster.calls.length).toBeGreaterThanOrEqual(1);
    for (const call of mockRoster.calls) {
      expect(call).toMatchObject({ workspaceId: WORKSPACE_A, limit: '50' });
      expect(call).not.toHaveProperty('channelId');
    }
  });

  it('filters the list by the chosen channel, shows a named chip, and sends only supported filters', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await applyChannel(/Asha Insta/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    expect(mockFake.callsOf('list')[1]).toMatchObject({ channelId: INSTAGRAM_CHANNEL, tab: 'all' });
    expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
    expect(screen.getByText('Channel Asha Insta')).toBeOnTheScreen();
    for (const call of mockFake.callsOf('list'))
      for (const key of ['assignee', 'assigneeId', 'label', 'labels', 'priority'])
        expect(call).not.toHaveProperty(key);
  });

  it('applies the channel together with dates in one read, and keeps the channel when only dates change', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
    await applyChannel(/Asha Boutique/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    expect(mockFake.callsOf('list')[1]).toMatchObject({
      channelId: WHATSAPP_CHANNEL,
      from: '2026-12-29',
    });
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    await screen.findByRole('radio', { name: 'All channels' });
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-28');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(3));
    expect(mockFake.callsOf('list')[2]).toMatchObject({
      channelId: WHATSAPP_CHANNEL,
      from: '2026-12-28',
    });
  });

  it('keeps the private POST search: the term goes only in the body, with the channel', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await applyChannel(/Asha Boutique/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'kurta Chitra');
    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(mockFake.callsOf('search')).toHaveLength(1));
    expect(mockFake.callsOf('search')[0]).toMatchObject({
      q: 'kurta Chitra',
      channelId: WHATSAPP_CHANNEL,
    });
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    for (const call of mockRoster.calls) expect(JSON.stringify(call)).not.toContain('Chitra');
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
  });

  it('resets the channel with the other filters and drops the chip', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await applyChannel(/Asha Insta/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    await openFilters();
    await fireEvent.press(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(3));
    expect(mockFake.callsOf('list')[2]).not.toHaveProperty('channelId');
    expect(screen.queryByText('Channel Asha Insta')).toBeNull();
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
  });

  it('refuses to apply a channel the roster no longer has, and reads nothing new', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await applyChannel(/Asha Insta/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    // The channel disappears from the workspace; the next roster read, made when the sheet opens, says so.
    mockRoster.setRoster(WORKSPACE_A, [buildRosterChannel(100, { displayName: 'Asha Boutique' })]);
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    expect(
      await screen.findByText(
        'The selected channel is no longer available. Choose another or all channels.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByRole('radio', { name: /Asha Insta/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.getByText('Filter conversations')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(2);
    // Choosing All channels is accepted and clears the stale filter.
    await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(3));
    expect(mockFake.callsOf('list')[2]).not.toHaveProperty('channelId');
  });

  it('clears a selected channel that disappeared when the roster is now empty, keeping the date filter', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await openFilters();
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-28');
    await applyChannel(/Asha Insta/);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    expect(mockFake.callsOf('list')[1]).toMatchObject({
      channelId: INSTAGRAM_CHANNEL,
      from: '2026-12-28',
    });
    // Every channel is gone; the next roster read, made when the sheet opens, says so.
    mockRoster.setRoster(WORKSPACE_A, []);
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    expect(await screen.findByText('No channels are connected yet.')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'The selected channel is no longer available. Choose another or all channels.'
      )
    ).toBeOnTheScreen();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByLabelText('From date (included)')).toHaveProp('value', '2026-12-28');
    // Applying while the stale choice is still the draft is refused: nothing is read and the sheet stays open.
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.getByText('Filter conversations')).toBeOnTheScreen();
    expect(mockFake.callsOf('list')).toHaveLength(2);
    // All channels clears the stale channel and the date range is kept.
    await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(3));
    expect(mockFake.callsOf('list')[2]).toMatchObject({ from: '2026-12-28' });
    expect(mockFake.callsOf('list')[2]).not.toHaveProperty('channelId');
    expect(screen.queryByText('Channel Asha Insta')).toBeNull();
    expect(screen.queryByText('Channel filter')).toBeNull();
    expect(screen.getByText('From 2026-12-28')).toBeOnTheScreen();
  });

  it('shows a roster failure inline, keeps the dates usable, and recovers on retry', async () => {
    seedChannels();
    // The read at mount and the reads made as the sheet opens twice all fail; the retry then succeeds.
    mockRoster.networkFailNext(3);
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    expect(
      await screen.findByText('Channels could not be loaded. You can still filter by date.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('radio')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    expect(mockFake.callsOf('list')[1]).not.toHaveProperty('channelId');
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Retry loading channels' }));
    expect(await screen.findByRole('radio', { name: 'All channels' })).toBeOnTheScreen();
  });

  it('closes the whole visit when the roster read is refused late, as the list does', async () => {
    seedChannels();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    mockRoster.failNext(403, 'forbidden');
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Chitra Nair')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
