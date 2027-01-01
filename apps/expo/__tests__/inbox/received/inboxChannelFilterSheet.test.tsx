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
const STALE_NOTICE = 'The selected channel is no longer available. Choose another or all channels.';

let mockFake = createFakeInbox();
let mockRoster = withChannelRoster(mockFake, {});
let mockWorkspace: { id: string; timezone: string; permissions: string[] } | undefined;

// Records the props of every Button and date TextInput render, so a test can keep the handlers of an earlier render.
const mockButtons: { label?: string; onPress?: () => void }[] = [];
const mockInputs: {
  placeholder?: string;
  onSubmitEditing?: () => void;
  onChangeText?: (text: string) => void;
}[] = [];
// The channel choice handler of every render of the selector, so a radio press from an earlier render can be replayed.
const mockChoices: { onChange: (channelId: string | undefined) => void }[] = [];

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
jest.mock('@repo/ui', () => {
  const react = jest.requireActual('react');
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: (typeof mockButtons)[number]) => {
      mockButtons.push({ label: props.label, onPress: props.onPress });
      return react.createElement(actual.Button, props);
    },
    TextInput: (props: (typeof mockInputs)[number]) => {
      mockInputs.push({
        placeholder: props.placeholder,
        onSubmitEditing: props.onSubmitEditing,
        onChangeText: props.onChangeText,
      });
      return react.createElement(actual.TextInput, props);
    },
  };
});
jest.mock('@/inbox/channelRoster/inboxChannelFilterField', () => {
  const react = jest.requireActual('react');
  const actual = jest.requireActual('@/inbox/channelRoster/inboxChannelFilterField');
  return {
    InboxChannelFilterField: (props: { onChange: (channelId: string | undefined) => void }) => {
      mockChoices.push({ onChange: props.onChange });
      return react.createElement(actual.InboxChannelFilterField, props);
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

// Presses Filters and waits for the settled roster choices of this opening.
async function openFilters() {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await screen.findByRole('radio', { name: 'All channels' });
}

// The Apply handler and the From date Enter handler of the latest render, kept for a later call.
function keptHandlers() {
  const apply = mockButtons.filter((button) => button.label === 'Apply filters').at(-1)?.onPress;
  const enter = mockInputs
    .filter((input) => input.placeholder === 'YYYY-MM-DD')
    .at(-2)?.onSubmitEditing;
  return { apply: apply!, enter: enter! };
}

// Waits until the fake server has seen this many list reads.
async function listCalls(count: number) {
  await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(count));
}

// Waits long enough for any stray timer-driven read to have happened.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));

beforeEach(() => {
  jest.clearAllMocks();
  mockButtons.length = 0;
  mockInputs.length = 0;
  mockChoices.length = 0;
  mockFake = createFakeInbox();
  mockRoster = withChannelRoster(mockFake, {
    [WORKSPACE_A]: [
      buildRosterChannel(100, { displayName: 'Asha Boutique' }),
      buildRosterChannel(101, { type: 'instagram', displayName: 'Asha Insta' }),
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
])(
  'the channel filter sheet keeps every choice tied to a settled roster on the %s route',
  (_layout, size) => {
    beforeEach(() => setWindow(size));

    it('offers no choice while the sheet refetches the roster, keeps dates usable, and carries the applied channel', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(2);
      expect(await screen.findByText('Bela Shah')).toBeOnTheScreen();

      // The next opening's roster read is held: the cached choices must not be offered meanwhile.
      const release = mockRoster.hold();
      await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
      expect(await screen.findByLabelText('Loading channels')).toBeOnTheScreen();
      expect(screen.queryByRole('radio')).toBeNull();
      await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-28');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(3);
      expect(mockFake.callsOf('list')[2]).toMatchObject({
        channelId: INSTAGRAM_CHANNEL,
        from: '2026-12-28',
      });
      // A late roster answer after the sheet closed shows nothing.
      await act(async () => release());
      await settle();
      expect(screen.queryByRole('radio')).toBeNull();
    });

    it('shows the fresh choices once the held read settles', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      const release = mockRoster.hold();
      await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
      expect(await screen.findByLabelText('Loading channels')).toBeOnTheScreen();
      expect(screen.queryByRole('radio')).toBeNull();
      await act(async () => release());
      expect(await screen.findByRole('radio', { name: 'All channels' })).toBeOnTheScreen();
      expect(screen.getAllByRole('radio')).toHaveLength(3);
    });

    it('ignores a kept Apply and a kept Enter after the same opening went A, B, A, and a fresh one still works', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      const kept = keptHandlers();

      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      await act(async () => {
        kept.apply();
        kept.enter();
      });
      await settle();
      expect(mockFake.callsOf('list')).toHaveLength(1);
      expect(screen.getByText('Filter conversations')).toBeOnTheScreen();

      // A date edit retires the handlers of the render before it as well.
      const afterChoices = keptHandlers();
      await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
      await act(async () => {
        afterChoices.apply();
        afterChoices.enter();
      });
      await settle();
      expect(mockFake.callsOf('list')).toHaveLength(1);

      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(2);
      expect(mockFake.callsOf('list')[1]).toMatchObject({
        channelId: WHATSAPP_CHANNEL,
        from: '2026-12-29',
      });
      // The fresh Enter handler works too.
      const fresh = keptHandlers();
      await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
      await screen.findByRole('radio', { name: 'All channels' });
      await act(async () => fresh.enter());
      await settle();
      expect(mockFake.callsOf('list')).toHaveLength(2);
    });

    it('ignores a kept Apply once the roster dropped the chosen channel in the same opening, then clears it with All channels', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      const kept = keptHandlers();
      const rosterReads = mockRoster.calls.length;

      // The connection drops and returns with the sheet open; the roster read again no longer has the chosen channel.
      mockRoster.setRoster(WORKSPACE_A, [
        buildRosterChannel(100, { displayName: 'Asha Boutique' }),
      ]);
      await act(async () => onlineManager.setOnline(false));
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(mockRoster.calls.length).toBeGreaterThan(rosterReads));
      expect(await screen.findByText(STALE_NOTICE)).toBeOnTheScreen();
      expect(screen.queryByRole('radio', { name: /Asha Insta/ })).toBeNull();

      await act(async () => {
        kept.apply();
        kept.enter();
      });
      await settle();
      expect(mockFake.callsOf('list').filter((call) => call.channelId)).toHaveLength(0);

      // The fresh handler refuses the stale choice, and All channels clears it.
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      expect(screen.getByText('Filter conversations')).toBeOnTheScreen();
      expect(mockFake.callsOf('list').filter((call) => call.channelId)).toHaveLength(0);
      await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await waitFor(() => expect(screen.queryByText('Filter conversations')).toBeNull());
    });

    it('offers no choice offline, applies dates only, and reads with the carried channel once back online', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(2);
      await openFilters();

      await act(async () => onlineManager.setOnline(false));
      await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
      await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-28');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await settle();
      expect(mockFake.callsOf('list')).toHaveLength(2);
      await act(async () => onlineManager.setOnline(true));
      await listCalls(3);
      expect(mockFake.callsOf('list')[2]).toMatchObject({
        channelId: INSTAGRAM_CHANNEL,
        from: '2026-12-28',
      });
    });

    it('closes the visit on a late roster refusal during the opening, and a kept Apply then does nothing', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      const kept = keptHandlers();

      const release = mockRoster.hold();
      await act(async () => onlineManager.setOnline(false));
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
      mockRoster.failNext(403, 'forbidden');
      await act(async () => release());
      expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
      const calls = mockFake.calls.length;
      await act(async () => {
        kept.apply();
        kept.enter();
      });
      await settle();
      expect(mockFake.calls).toHaveLength(calls);
      expect(screen.queryByRole('radio')).toBeNull();
    });
  }
);

describe.each([
  ['desktop', WIDE],
  ['narrow', NARROW],
])(
  'the channel filter sheet ignores retained choice and date handlers on the %s route',
  (_layout, size) => {
    beforeEach(() => setWindow(size));

    // The date input handlers of the latest render (the From field is the second-to-last date input, the To field the last).
    const keptFromChange = () =>
      mockInputs.filter((input) => input.placeholder === 'YYYY-MM-DD').at(-2)!.onChangeText!;

    it('does not let a retained radio overwrite a newer B or All choice, and the fresh Apply keeps the newer one', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      const keptA = mockChoices.at(-1)!.onChange;

      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      await act(async () => keptA(WHATSAPP_CHANNEL));
      expect(screen.getByRole('radio', { name: /Asha Insta/ })).toBeChecked();
      expect(screen.getByRole('radio', { name: /Asha Boutique/ })).not.toBeChecked();
      const keptB = mockChoices.at(-1)!.onChange;

      await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
      await act(async () => {
        keptA(WHATSAPP_CHANNEL);
        keptB(INSTAGRAM_CHANNEL);
      });
      expect(screen.getByRole('radio', { name: 'All channels' })).toBeChecked();
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await waitFor(() => expect(screen.queryByText('Filter conversations')).toBeNull());
      await settle();
      // All channels was the newest choice, so no channel reaches the list.
      expect(mockFake.callsOf('list').filter((call) => call.channelId)).toHaveLength(0);
    });

    it('keeps the newer B when a retained A is replayed and then applies B, not A', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      const keptA = mockChoices.at(-1)!.onChange;
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      await act(async () => keptA(WHATSAPP_CHANNEL));
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(2);
      expect(mockFake.callsOf('list')[1]).toMatchObject({ channelId: INSTAGRAM_CHANNEL });
    });

    it('ignores a retained radio after the roster was read again, and the fresh radios still work', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      const keptAll = mockChoices.at(-1)!.onChange;
      const rosterReads = mockRoster.calls.length;

      await act(async () => onlineManager.setOnline(false));
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(mockRoster.calls.length).toBeGreaterThan(rosterReads));
      await screen.findByRole('radio', { name: 'All channels' });
      await act(async () => {
        keptAll(WHATSAPP_CHANNEL);
        keptAll(undefined);
      });
      expect(screen.getByRole('radio', { name: 'All channels' })).toBeChecked();
      expect(screen.getByRole('radio', { name: /Asha Boutique/ })).not.toBeChecked();

      await fireEvent.press(screen.getByRole('radio', { name: /Asha Boutique/ }));
      expect(screen.getByRole('radio', { name: /Asha Boutique/ })).toBeChecked();
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await waitFor(() =>
        expect(mockFake.callsOf('list').at(-1)).toMatchObject({ channelId: WHATSAPP_CHANNEL })
      );
      // Reconnecting re-read the list once without a channel; the only channel ever sent is the chosen one.
      expect(
        mockFake
          .callsOf('list')
          .every((call) => !call.channelId || call.channelId === WHATSAPP_CHANNEL)
      ).toBe(true);
    });

    it('ignores a retained radio while offline and while the roster refetch is held', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
      const kept = mockChoices.at(-1)!.onChange;

      await act(async () => onlineManager.setOnline(false));
      await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
      await act(async () => kept(WHATSAPP_CHANNEL));
      const release = mockRoster.hold();
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
      await act(async () => {
        kept(WHATSAPP_CHANNEL);
        kept(undefined);
      });
      await act(async () => release());
      await screen.findByRole('radio', { name: 'All channels' });
      // Nothing the retained handler tried got in: the earlier B is still the choice.
      expect(screen.getByRole('radio', { name: /Asha Insta/ })).toBeChecked();
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await waitFor(() =>
        expect(mockFake.callsOf('list').at(-1)).toMatchObject({ channelId: INSTAGRAM_CHANNEL })
      );
      // Reconnecting re-read the list once without a channel; the only channel ever sent is the chosen one.
      expect(
        mockFake
          .callsOf('list')
          .every((call) => !call.channelId || call.channelId === INSTAGRAM_CHANNEL)
      ).toBe(true);
    });

    it('changes nothing when a retained date handler fires, and the current one still types', async () => {
      seedChannels();
      await render(<InboxHome />, { wrapper: Wrapper });
      await screen.findByText('Chitra Nair');
      await openFilters();
      const stale = keptFromChange();
      await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-29');
      await act(async () => stale('2026-01-01'));
      expect(screen.getByLabelText('From date (included)')).toHaveProp('value', '2026-12-29');

      const current = keptFromChange();
      await act(async () => current('2026-12-30'));
      expect(screen.getByLabelText('From date (included)')).toHaveProp('value', '2026-12-30');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
      await listCalls(2);
      expect(mockFake.callsOf('list')[1]).toMatchObject({ from: '2026-12-30' });
    });
  }
);

it('retires the date-only offline panel on a late same-root refusal without exposing cached records', async () => {
  seedChannels();
  await render(<InboxHome />, { wrapper: Wrapper });
  await screen.findByText('Chitra Nair');
  const previousRosterReads = mockRoster.calls.length;
  const release = mockRoster.hold();
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
  await waitFor(() => expect(mockRoster.calls.length).toBeGreaterThan(previousRosterReads));

  await act(async () => onlineManager.setOnline(false));
  expect(await screen.findByTestId('inbox-offline')).toBeOnTheScreen();
  expect(await screen.findByLabelText('From date (included)')).toBeOnTheScreen();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.queryByText('Chitra Nair')).toBeNull();
  expect(screen.queryByText('Asha Boutique')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('From date (included)'), '2026-12-28');
  const offlineHandlers = keptHandlers();
  const calls = mockFake.calls.length;

  mockRoster.failNext(403, 'forbidden');
  await act(async () => release());
  expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
  expect(screen.queryByLabelText('From date (included)')).toBeNull();
  await act(async () => {
    offlineHandlers.apply();
    offlineHandlers.enter();
    onlineManager.setOnline(true);
  });
  await settle();
  expect(mockFake.calls).toHaveLength(calls);
  expect(screen.getByTestId('inbox-access-changed')).toBeOnTheScreen();
});

it('never dispatches a carried channel after reconnect until a fresh roster proves it', async () => {
  seedChannels();
  await render(<InboxHome />, { wrapper: Wrapper });
  await screen.findByText('Chitra Nair');
  await openFilters();
  await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
  await listCalls(2);
  await openFilters();
  await act(async () => onlineManager.setOnline(false));
  expect(await screen.findByTestId('inbox-offline')).toBeOnTheScreen();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.queryByText('Bela Shah')).toBeNull();
  expect(screen.queryByText('Asha Insta')).toBeNull();

  mockRoster.setRoster(WORKSPACE_A, [buildRosterChannel(100, { displayName: 'Asha Boutique' })]);
  const release = mockRoster.hold();
  const previousRosterReads = mockRoster.calls.length;
  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => expect(mockRoster.calls.length).toBeGreaterThan(previousRosterReads));
  expect(mockFake.callsOf('list')).toHaveLength(2);
  expect(screen.queryByRole('radio')).toBeNull();

  await act(async () => release());
  expect(await screen.findByText(STALE_NOTICE)).toBeOnTheScreen();
  await settle();
  expect(mockFake.callsOf('list')).toHaveLength(2);
  await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Apply filters' }));
  await listCalls(3);
  expect(mockFake.callsOf('list')[2]?.channelId).toBeUndefined();
  expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
});
