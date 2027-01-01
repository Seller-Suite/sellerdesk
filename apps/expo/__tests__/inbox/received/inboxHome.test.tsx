import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  SYNTHETIC_PHONE,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WORKSPACE_B = uuid(7002);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

let mockFake = createFakeInbox();
let mockWorkspace: { id: string; timezone: string; permissions: string[] } | undefined;
let mockSelectionReady = true;
let mockUserId: string | undefined = 'user-seller-1';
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
    isSelectionReady: mockSelectionReady,
    selectionProof: mockAuthority.selectionProof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: mockUserId
        ? { user: { id: mockUserId }, session: { id: mockSessionId, userId: mockUserId } }
        : undefined,
      isPending: false,
      isRefetching: false,
      error: null,
    }),
  },
}));
jest.mock('@/shell/shellHeader', () => ({ ShellHeader: () => null }));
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

// Seeds one workspace with a named customer thread and an unnamed, unread contact.
function seedWorkspaceA() {
  const first = buildConversation(1, {
    customer: { id: uuid(300), displayName: 'Asha Rao' },
    lastMessagePreview: 'Is the blue kurta in stock?',
    sortAt: '2026-12-30T11:00:00.000Z',
    unreadCount: 2,
  });
  const second = buildConversation(2, {
    unreadCount: 0,
    needsAction: false,
    needsActionReason: null,
    lastMessagePreview: 'Thanks, received',
    sortAt: '2026-12-30T09:00:00.000Z',
    status: 'resolved',
  });
  mockFake.addConversation(WORKSPACE_A, {
    item: first,
    messages: [
      buildMessage(1, first.id, { content: 'Hi there' }),
      buildMessage(2, first.id, { content: 'Is the blue kurta in stock?' }),
    ],
  });
  mockFake.addConversation(WORKSPACE_A, {
    item: second,
    messages: [buildMessage(3, second.id, { content: 'Thanks, received' })],
  });
  return { first, second };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFake = createFakeInbox();
  mockSelectionReady = true;
  mockUserId = 'user-seller-1';
  mockSessionId = 'session-1';
  mockWorkspace = {
    id: WORKSPACE_A,
    timezone: 'Asia/Kolkata',
    permissions: ['inbox.read', 'inbox.reply'],
  };
  setWindow(WIDE);
  setAppState('active');
});
afterAll(() => setWindow(NARROW));

describe('InboxHome received conversations', () => {
  it('lists conversations with server counts, unread badges and no full phone number', async () => {
    seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });

    expect(await screen.findByTestId(`conversation-row-${uuid(1)}`)).toBeOnTheScreen();
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getByLabelText('2 unread')).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Unread.*1/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /All.*2/ })).toBeOnTheScreen();
    // The unnamed contact is masked and the number never appears in the list.
    expect(screen.getByText('••••9999')).toBeOnTheScreen();
    expect(screen.queryByText(new RegExp(SYNTHETIC_PHONE.slice(1)))).toBeNull();
    expect(screen.getByText('Select a conversation')).toBeOnTheScreen();
  });

  it('opens a thread with the newest message at the bottom and marks it read through its newest message', async () => {
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    const detail = await screen.findByTestId('conversation-detail');
    expect(await within(detail).findByText('Is the blue kurta in stock?')).toBeOnTheScreen();
    const bubbles = within(detail).getAllByTestId(/^message-/);
    // The thread list is inverted, so the newest message comes first in the tree and is drawn at the bottom.
    expect(bubbles.map((bubble) => bubble.props.testID)).toEqual([
      `message-${uuid(1002)}`,
      `message-${uuid(1001)}`,
    ]);

    await waitFor(() =>
      expect(mockFake.callsOf('read')).toEqual([
        expect.objectContaining({
          workspaceId: WORKSPACE_A,
          conversationId: first.id,
          source: 'open',
          throughMessageId: uuid(1002),
        }),
      ])
    );
    // The badge and the Unread count come from the server after the read, not from a local guess.
    await waitFor(() => expect(screen.queryByLabelText('2 unread')).toBeNull());
    expect(screen.getByRole('tab', { name: 'Unread, 0' })).toBeOnTheScreen();
    expect(mockFake.callsOf('read')).toHaveLength(1);
  });

  it('does not try to mark read without the reply permission but still shows the thread', async () => {
    mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    expect(await screen.findByText('Hi there')).toBeOnTheScreen();
    expect(mockFake.callsOf('read')).toHaveLength(0);
    expect(screen.getByLabelText('2 unread')).toBeOnTheScreen();
  });

  it('filters by the four tabs on the server and keeps the counts', async () => {
    seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');

    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await waitFor(() => expect(mockFake.callsOf('list').at(-1)).toMatchObject({ tab: 'unread' }));
    await waitFor(() => expect(screen.queryByText('••••9999')).toBeNull());
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('tab', { name: /Resolved/ }));
    expect(await screen.findByText('••••9999')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: /Needs Action/ }));
    await waitFor(() =>
      expect(mockFake.callsOf('list').at(-1)).toMatchObject({ tab: 'needs_action' })
    );
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
  });

  it('offers an explicit search box, and no list read ever carries a search term', async () => {
    seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');

    expect(screen.getByLabelText('Search conversations')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Find' })).toBeOnTheScreen();
    expect(screen.queryByText('Search is unavailable for now.')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'asha');
    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await waitFor(() => expect(mockFake.callsOf('list').at(-1)).toMatchObject({ tab: 'unread' }));
    for (const call of mockFake.callsOf('list')) expect(call).not.toHaveProperty('q');
    expect(mockFake.callsOf('search')).toHaveLength(0);
  });

  it('refreshes to show a conversation that arrived after the first load', async () => {
    seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');

    const arrived = buildConversation(3, {
      customer: { id: uuid(301), displayName: 'Ravi Kumar' },
      lastMessagePreview: 'New order enquiry',
      sortAt: '2026-12-30T12:00:00.000Z',
    });
    mockFake.addConversation(WORKSPACE_A, {
      item: arrived,
      messages: [buildMessage(4, arrived.id, { content: 'New order enquiry' })],
    });
    expect(screen.queryByText('Ravi Kumar')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Ravi Kumar')).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /All.*3/ })).toBeOnTheScreen();
  });

  it('refreshes the open thread with the list and marks the new message read', async () => {
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    const thread = await screen.findByTestId('conversation-detail');
    await within(thread).findByText('Is the blue kurta in stock?');
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));

    // A new customer message arrives while the thread is open.
    const record = mockFake.workspaces.get(WORKSPACE_A)![0]!;
    record.messages.push(buildMessage(5, first.id, { content: 'Can you deliver today?' }));
    record.item = { ...record.item, unreadCount: 1, lastMessagePreview: 'Can you deliver today?' };
    expect(within(thread).queryByText('Can you deliver today?')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await within(thread).findByText('Can you deliver today?')).toBeOnTheScreen();
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(2));
    expect(mockFake.callsOf('read')[1]).toMatchObject({
      conversationId: first.id,
      throughMessageId: uuid(1005),
    });
    await waitFor(() => expect(screen.queryByLabelText('1 unread')).toBeNull());
  });

  it('pages conversations and older messages with the server cursors', async () => {
    for (let n = 1; n <= 32; n += 1)
      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(n, {
          customer: { id: uuid(400 + n), displayName: `Customer ${n}` },
          sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
        }),
        messages: Array.from({ length: 31 }, (_, index) =>
          buildMessage(index + 1, uuid(n), {
            content: `Body ${index + 1}`,
            providerCreatedAt: `2026-12-01T10:${String(index).padStart(2, '0')}:00.000Z`,
            id: uuid(5000 + n * 100 + index),
          })
        ),
      });
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Customer 32');
    expect(screen.queryByText('Customer 1')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(mockFake.callsOf('list').at(-1)).toMatchObject({ cursor: '30' }));

    await fireEvent.press(await screen.findByTestId(`conversation-row-${uuid(27)}`));
    await screen.findByText('Body 31');
    expect(screen.queryByText('Body 1')).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Load earlier messages' }));
    // The oldest message sits beyond the rendered window; the second page was requested with the server cursor and history ended.
    await waitFor(() =>
      expect(mockFake.callsOf('timeline').at(-1)).toMatchObject({ cursor: '30' })
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull()
    );
  });

  it('shows the first-time connect screen only when the workspace has no conversations', async () => {
    mockFake.workspaces.set(WORKSPACE_A, []);
    await render(<InboxHome />, { wrapper: Wrapper });
    expect(await screen.findByText('Connect your first channel')).toBeOnTheScreen();
  });

  it('shows an empty tab, an error with retry, and never an empty list for a failed read', async () => {
    seedWorkspaceA();
    mockFake.failNext('list');
    await render(<InboxHome />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load conversations.');
    expect(screen.queryByText('No conversations here')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
  });

  it('shows a thread error with retry when the conversation cannot be read', async () => {
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');
    mockFake.failNext('timeline', 1, 500, 'internal_error');
    await fireEvent.press(screen.getByTestId(`conversation-row-${first.id}`));
    expect(await screen.findByText('Could not load messages.')).toBeOnTheScreen();
    expect(mockFake.callsOf('read')).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Hi there')).toBeOnTheScreen();
  });

  it('renders private notes, deleted messages and unsupported kinds without exposing hidden content', async () => {
    const conversation = buildConversation(1, {
      customer: { id: uuid(300), displayName: 'Asha Rao' },
    });
    mockFake.addConversation(WORKSPACE_A, {
      item: conversation,
      messages: [
        buildMessage(1, conversation.id, {
          content: 'Internal only',
          isPrivate: true,
          direction: 'outgoing',
          origin: 'seller',
        }),
        buildMessage(2, conversation.id, { content: 'secret body', isDeleted: true }),
        buildMessage(3, conversation.id, { content: '', kind: 'media' }),
      ],
    });
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${conversation.id}`));
    expect(await screen.findByText('Private note')).toBeOnTheScreen();
    expect(screen.getByText('This message was deleted.')).toBeOnTheScreen();
    expect(screen.queryByText('secret body')).toBeNull();
    expect(screen.getByText('Media')).toBeOnTheScreen();
  });

  it('scopes every read to the selected workspace and drops selection and data on a switch', async () => {
    const { first } = seedWorkspaceA();
    const other = buildConversation(9, {
      customer: { id: uuid(309), displayName: 'Globex Buyer' },
      lastMessagePreview: 'Other tenant message',
    });
    mockFake.addConversation(WORKSPACE_B, { item: other, messages: [buildMessage(9, other.id)] });
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    await screen.findByText('Hi there');

    mockWorkspace = { id: WORKSPACE_B, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    await view.rerender(<InboxHome />);
    expect(await screen.findByText('Globex Buyer')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.queryByText('Hi there')).toBeNull();
    expect(screen.getByText('Select a conversation')).toBeOnTheScreen();
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ workspaceId: WORKSPACE_B });
    expect(
      mockFake.calls.filter(
        (call) => call.workspaceId === WORKSPACE_B && call.conversationId === first.id
      )
    ).toEqual([]);
  });

  it('drops the previous person state when the signed-in user changes', async () => {
    seedWorkspaceA();
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');
    const before = mockFake.callsOf('list').length;
    mockUserId = 'user-seller-2';
    await view.rerender(<InboxHome />);
    await waitFor(() => expect(mockFake.callsOf('list').length).toBeGreaterThan(before));
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
  });

  it('never queries without a user, a ready selection, a workspace or the inbox.read permission', async () => {
    seedWorkspaceA();
    mockSelectionReady = false;
    const view = await render(<InboxHome />, { wrapper: Wrapper });
    expect(screen.getByText('Loading conversations')).toBeOnTheScreen();
    mockSelectionReady = true;
    mockUserId = undefined;
    await view.rerender(<InboxHome />);
    expect(screen.getByText('Loading conversations')).toBeOnTheScreen();
    mockUserId = 'user-seller-1';
    mockWorkspace = undefined;
    await view.rerender(<InboxHome />);
    expect(screen.getByText('Loading conversations')).toBeOnTheScreen();
    mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: ['orders.read'] };
    await view.rerender(<InboxHome />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You do not have access to the inbox in this workspace.'
    );
    expect(mockFake.calls).toEqual([]);
  });

  it('treats another tenant as a refusal and shows no conversation', async () => {
    seedWorkspaceA();
    mockWorkspace = { id: WORKSPACE_B, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    await render(<InboxHome />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(/Your access to this inbox changed/);
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('shows one pane at a time on a narrow screen and returns to the list with Back', async () => {
    setWindow(NARROW);
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    expect(await screen.findByText('Hi there')).toBeOnTheScreen();
    expect(screen.queryByTestId('conversation-list')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to conversations' }));
    expect(await screen.findByTestId('conversation-list')).toBeOnTheScreen();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
  });

  it('shows the list and the thread side by side on a wide screen', async () => {
    const { first } = seedWorkspaceA();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    expect(await screen.findByText('Hi there')).toBeOnTheScreen();
    expect(screen.getByTestId('conversation-list')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Back to conversations' })).toBeNull();
  });
});
