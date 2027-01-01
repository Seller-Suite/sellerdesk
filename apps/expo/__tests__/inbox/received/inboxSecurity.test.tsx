import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  SYNTHETIC_PHONE,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };
const PHONE_PATTERN = new RegExp(SYNTHETIC_PHONE.replace('+', '\\+'));
const MESSAGE_TEXT = 'Is the blue kurta in stock?';

let mockFake = createFakeInbox();
let mockWorkspace: { id: string; timezone: string; permissions: string[] } | undefined;
let mockSelectionReady = true;
let mockUserId: string | undefined = 'user-seller-1';
let mockSessionId = 'session-1';
let mockSessionOwner: string | undefined;
let mockSessionPending = false;
let mockSessionRefetching = false;
let mockSessionError: Error | null = null;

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
        ? {
            user: { id: mockUserId },
            session: { id: mockSessionId, userId: mockSessionOwner ?? mockUserId },
          }
        : undefined,
      isPending: mockSessionPending,
      isRefetching: mockSessionRefetching,
      error: mockSessionError,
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

// Seeds one workspace with an unread named thread and a second thread to switch to.
function seedWorkspace() {
  const first = buildConversation(1, {
    customer: { id: uuid(300), displayName: 'Asha Rao' },
    lastMessagePreview: MESSAGE_TEXT,
    sortAt: '2026-12-30T11:00:00.000Z',
    unreadCount: 2,
  });
  const second = buildConversation(2, {
    customer: { id: uuid(301), displayName: 'Bela Shah' },
    lastMessagePreview: 'Thanks, received',
    sortAt: '2026-12-30T09:00:00.000Z',
    unreadCount: 0,
  });
  mockFake.addConversation(WORKSPACE_A, {
    item: first,
    messages: [buildMessage(1, first.id, { content: MESSAGE_TEXT })],
  });
  mockFake.addConversation(WORKSPACE_A, {
    item: second,
    messages: [buildMessage(2, second.id, { content: 'Thanks, received' })],
  });
  return { first, second };
}

// Opens the first thread and waits until its contact and message are on the screen.
async function openFirstThread(firstId: string) {
  await fireEvent.press(await screen.findByTestId(`conversation-row-${firstId}`));
  await screen.findByTestId('conversation-detail');
  await screen.findByText(PHONE_PATTERN);
}

// True when no contact detail of the open thread is drawn anywhere.
function expectNoContactOrMessages() {
  expect(screen.queryByText(PHONE_PATTERN)).toBeNull();
  expect(screen.queryAllByTestId(/^message-/)).toHaveLength(0);
}

const appStateHandlers = new Set<(state: string) => void>();

beforeEach(() => {
  jest.clearAllMocks();
  appStateHandlers.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    handler: (state: string) => void
  ) => {
    appStateHandlers.add(handler);
    return { remove: () => appStateHandlers.delete(handler) };
  }) as never);
  mockFake = createFakeInbox();
  mockSelectionReady = true;
  mockUserId = 'user-seller-1';
  mockSessionId = 'session-1';
  mockSessionOwner = undefined;
  mockSessionPending = false;
  mockSessionRefetching = false;
  mockSessionError = null;
  mockWorkspace = {
    id: WORKSPACE_A,
    timezone: 'Asia/Kolkata',
    permissions: ['inbox.read', 'inbox.reply'],
  };
  setWindow(WIDE);
  setAppState('active');
  onlineManager.setOnline(true);
});
afterEach(() => onlineManager.setOnline(true));
afterAll(() => setWindow(NARROW));

describe('outages and failures retire what was cached', () => {
  it('hides the cached contact, messages and rows when a refresh meets a server error', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockFake.failNext('detail', 1, 500, 'internal_error');
    mockFake.failNext('list', 1, 500, 'internal_error');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(screen.queryByText(PHONE_PATTERN)).toBeNull());
    expectNoContactOrMessages();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();
  });

  it('hides the contact and messages when only the message read fails', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockFake.failNext('timeline', 1, 500, 'internal_error');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('Could not load messages.')).toBeTruthy();
    expectNoContactOrMessages();
  });

  it('hides cached data while the device is offline and shows it again from a fresh read', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    await act(async () => onlineManager.setOnline(false));
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findAllByText(/offline/i)).not.toHaveLength(0);
    expectNoContactOrMessages();
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();

    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByText(PHONE_PATTERN)).toBeTruthy();
  });

  it('hides cached data when a refresh loses the network entirely', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockFake.networkFailNext('detail');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('Could not load this conversation.')).toBeTruthy();
    expectNoContactOrMessages();
  });
});

describe('a real refusal latches the visit', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('shows nothing and reads no more after a %s %s on the open thread', async (status, code) => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockFake.failNext('detail', 1, status, code);
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();

    // Coming back online does not reopen it, and nothing else is requested.
    const callsAfterRefusal = mockFake.calls.length;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(mockFake.calls).toHaveLength(callsAfterRefusal);
    expect(screen.getByTestId('inbox-access-changed')).toBeTruthy();
  });

  it('latches on a refusal of the conversation list', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);

    mockFake.failNext('list', 1, 401, 'unauthorized');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();
  });

  it('latches on a real 401 that arrives from a thread already closed', async () => {
    const { first, second } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });

    // The first thread's detail read is held in flight while the seller moves to the second thread.
    const release = mockFake.hold('detail');
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    await waitFor(() => expect(mockFake.callsOf('detail')).toHaveLength(1));
    await fireEvent.press(screen.getByTestId(`conversation-row-${second.id}`));
    await waitFor(() => expect(mockFake.callsOf('detail')).toHaveLength(2));
    await screen.findByTestId(`message-${uuid(1002)}`);

    mockFake.failNext('detail', 1, 401, 'unauthorized');
    await act(async () => release());

    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    expect(screen.queryByText('Bela Shah')).toBeNull();
  });

  it('discards a read that lands after the visit was refused', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);

    const release = mockFake.hold('timeline');
    await fireEvent.press(screen.getByTestId(`conversation-row-${first.id}`));
    await waitFor(() => expect(mockFake.callsOf('timeline')).toHaveLength(1));
    mockFake.failNext('list', 1, 403, 'forbidden');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    await act(async () => release());

    expectNoContactOrMessages();
    expect(screen.getByTestId('inbox-access-changed')).toBeTruthy();
  });
});

describe('a missing thread is scoped to that thread', () => {
  it('drops only that thread, keeps the list and says so', async () => {
    const { first, second } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    mockFake.failNext('detail', 1, 404, 'conversation_not_found');
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    expect(await screen.findByText('That conversation is no longer available.')).toBeTruthy();
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    expect(screen.getByTestId(`conversation-row-${second.id}`)).toBeTruthy();
  });

  it('treats a missing timeline the same way and can still open another thread', async () => {
    const { first, second } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    mockFake.failNext('timeline', 1, 404, 'conversation_not_found');
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    expect(await screen.findByText('That conversation is no longer available.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`conversation-row-${second.id}`));
    expect(await screen.findByTestId(`message-${uuid(1002)}`)).toBeTruthy();
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
  });
});

describe('automatic mark-read', () => {
  it('marks a fresh, active, authorised thread read once', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
    expect(mockFake.callsOf('read')[0]).toEqual(
      expect.objectContaining({ conversationId: first.id, throughMessageId: uuid(1001) })
    );
  });

  it('does not mark read without the reply permission', async () => {
    mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    await act(async () => {});
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('does not mark read while the app is in the background, then does once it is active', async () => {
    setAppState('background');
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await act(async () => {});
    expect(mockFake.callsOf('read')).toHaveLength(0);
    expect(mockFake.callsOf('list')).toHaveLength(0);
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();

    setAppState('active');
    await act(async () => appStateHandlers.forEach((handler) => handler('active')));
    await openFirstThread(first.id);
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
  });

  it('does not mark read when the messages could not be read', async () => {
    const { first } = seedWorkspace();
    mockFake.failNext('timeline', 1, 500, 'internal_error');
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    expect(await screen.findByText('Could not load messages.')).toBeTruthy();
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('does not mark read when the conversation could not be read', async () => {
    const { first } = seedWorkspace();
    mockFake.failNext('detail', 1, 500, 'internal_error');
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    expect(await screen.findByText('Could not load this conversation.')).toBeTruthy();
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('does not mark read after the visit was refused', async () => {
    const { first } = seedWorkspace();
    mockFake.failNext('detail', 1, 403, 'forbidden');
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));

    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('does not mark a thread read that was closed before its reads landed', async () => {
    const { first, second } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    const release = mockFake.hold('timeline');
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    await waitFor(() => expect(mockFake.callsOf('timeline')).toHaveLength(1));
    await fireEvent.press(screen.getByTestId(`conversation-row-${second.id}`));
    await screen.findByTestId(`message-${uuid(1002)}`);
    await act(async () => release());
    await act(async () => {});

    expect(
      mockFake.callsOf('read').filter((call) => call.conversationId === first.id)
    ).toHaveLength(0);
  });
});

describe('the visit follows who is reading', () => {
  it('drops everything and starts over when the signed-in user changes', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    const listCalls = mockFake.callsOf('list').length;

    const release = mockFake.hold('list');
    mockUserId = 'user-seller-2';
    await rerender(<InboxHome />);

    await waitFor(() => expect(mockFake.callsOf('list').length).toBeGreaterThan(listCalls));
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
  });

  it('shows nothing when the user signs out', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockUserId = undefined;
    await rerender(<InboxHome />);

    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(screen.getByTestId('inbox-loading')).toBeTruthy();
  });

  it('drops everything when read access is withdrawn and does not read again', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    const callsBefore = mockFake.calls.length;

    mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: [] };
    await rerender(<InboxHome />);

    expect(screen.getByText('You do not have access to the inbox in this workspace.')).toBeTruthy();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(mockFake.calls).toHaveLength(callsBefore);
  });

  it('stops marking read when reply access is withdrawn', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));

    mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: ['inbox.read'] };
    mockFake.setCapabilityPermissions(['inbox.read']);
    await rerender(<InboxHome />);
    await act(async () => {});

    expect(mockFake.callsOf('read')).toHaveLength(1);
  });

  it('starts a new visit and shows nothing old when the API client changes', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);

    mockFake = createFakeInbox();
    await rerender(<InboxHome />);

    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
  });

  it('shows nothing and reads nothing while the workspace selection is not ready', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    const callsBefore = mockFake.calls.length;

    mockSelectionReady = false;
    await rerender(<InboxHome />);

    expect(screen.getByTestId('inbox-loading')).toBeTruthy();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(mockFake.calls).toHaveLength(callsBefore);
  });

  it('discards a late list read that belongs to a previous user', async () => {
    const { first } = seedWorkspace();
    const release = mockFake.hold('list');
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(1));

    mockUserId = 'user-seller-2';
    await rerender(<InboxHome />);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    await screen.findByTestId(`conversation-row-${first.id}`);
    await act(async () => release());

    expect(screen.getAllByTestId(`conversation-row-${first.id}`)).toHaveLength(1);
  });

  it('starts a fresh visit when the session changes for the same user', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    const listCalls = mockFake.callsOf('list').length;

    const release = mockFake.hold('list');
    mockSessionId = 'session-2';
    await rerender(<InboxHome />);

    await waitFor(() => expect(mockFake.callsOf('list').length).toBeGreaterThan(listCalls));
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
  });

  it('lets a new session reopen a visit that an earlier session had refused', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);
    mockFake.failNext('list', 1, 401, 'unauthorized');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();

    mockSessionId = 'session-2';
    await rerender(<InboxHome />);

    expect(await screen.findByTestId(`conversation-row-${first.id}`)).toBeTruthy();
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
  });
});

describe('the visit needs a settled, coherent session', () => {
  // Each way the real session hook can stop vouching for the user, applied to the mocked hook.
  const unsettled: [string, () => void, boolean][] = [
    ['still loading', () => (mockSessionPending = true), false],
    ['refetching', () => (mockSessionRefetching = true), false],
    ['in error', () => (mockSessionError = new Error('session lookup failed')), true],
    ['owned by another user', () => (mockSessionOwner = 'user-seller-2'), true],
  ];

  it.each(unsettled)(
    'hides the cached thread, contact and rows at once and reads nothing while the session is %s',
    async (_name, unsettle, failed) => {
      const { first } = seedWorkspace();
      const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
      await openFirstThread(first.id);
      await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
      const callsBefore = mockFake.calls.length;

      unsettle();
      await rerender(<InboxHome />);

      expect(screen.getByTestId('inbox-loading')).toBeTruthy();
      expect(screen.queryByText('Asha Rao')).toBeNull();
      expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();
      expectNoContactOrMessages();
      expect(screen.queryByTestId('conversation-detail')).toBeNull();
      const notice = screen.queryByText(
        'We could not confirm your session, so the inbox is hidden. Reload to try again.'
      );
      if (failed) expect(notice).toBeTruthy();
      else expect(notice).toBeNull();
      await act(async () => {});
      expect(mockFake.calls).toHaveLength(callsBefore);
    }
  );

  it.each(unsettled)(
    'purges what was cached and starts a new visit from fresh reads once the session settles after being %s',
    async (_name, unsettle) => {
      const { first } = seedWorkspace();
      const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
      await openFirstThread(first.id);
      await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
      const listCalls = mockFake.callsOf('list').length;

      unsettle();
      await rerender(<InboxHome />);
      mockSessionPending = false;
      mockSessionRefetching = false;
      mockSessionError = null;
      mockSessionOwner = undefined;
      const release = mockFake.hold('list');
      await rerender(<InboxHome />);

      // The old rows and thread are gone while the new visit's first read is still in flight.
      await waitFor(() => expect(mockFake.callsOf('list').length).toBeGreaterThan(listCalls));
      expect(screen.queryByText('Asha Rao')).toBeNull();
      expect(screen.queryByTestId('conversation-detail')).toBeNull();
      expectNoContactOrMessages();
      await act(async () => release());
      expect(await screen.findByText('Asha Rao')).toBeTruthy();
      expect(screen.queryByTestId('conversation-detail')).toBeNull();
    }
  );

  it.each(unsettled)(
    'reads nothing and shows nothing when the app opens with the session %s',
    async (_name, unsettle) => {
      seedWorkspace();
      unsettle();
      await render(<InboxHome />, { wrapper: Wrapper });
      await act(async () => {});

      expect(screen.getByTestId('inbox-loading')).toBeTruthy();
      expect(screen.queryByText('Asha Rao')).toBeNull();
      expect(mockFake.calls).toHaveLength(0);
    }
  );

  it('does not mark a thread read from a visit that a session refetch retired', async () => {
    const { first } = seedWorkspace();
    const release = mockFake.hold('timeline');
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${first.id}`));
    await waitFor(() => expect(mockFake.callsOf('timeline')).toHaveLength(1));

    mockSessionRefetching = true;
    await rerender(<InboxHome />);
    await act(async () => release());
    await act(async () => {});

    expect(mockFake.callsOf('read')).toHaveLength(0);
    expectNoContactOrMessages();
  });
});

describe('automatic mark-read never waits for the network', () => {
  it('hides everything the moment the device goes offline, before any request fails or pauses', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
    const callsBefore = mockFake.calls.length;

    await act(async () => onlineManager.setOnline(false));

    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();
    expectNoContactOrMessages();
    expect((await screen.findAllByText(/offline/i)).length).toBeGreaterThan(0);
    await act(async () => {});
    expect(mockFake.calls).toHaveLength(callsBefore);
  });

  it('shows nothing cached after the network returns until fresh reads land, then marks through the fresh newest message', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));
    const before = {
      list: mockFake.callsOf('list').length,
      detail: mockFake.callsOf('detail').length,
      timeline: mockFake.callsOf('timeline').length,
    };

    // While the device was away a newer customer message reached the server.
    const record = mockFake.workspaces
      .get(WORKSPACE_A)!
      .find((entry) => entry.item.id === first.id)!;
    record.messages.push(buildMessage(9, first.id, { content: 'Arrived while offline' }));
    record.item = { ...record.item, unreadCount: 1 };
    await act(async () => onlineManager.setOnline(false));
    // Every read of the new mount is held in flight, so nothing fresh can have landed yet.
    const releases = [mockFake.hold('list'), mockFake.hold('detail'), mockFake.hold('timeline')];
    await act(async () => onlineManager.setOnline(true));

    // The reads have started again, and neither the old rows nor the old contact nor the old messages reappear; nothing is marked.
    await waitFor(() => {
      expect(mockFake.callsOf('list').length).toBeGreaterThan(before.list);
      expect(mockFake.callsOf('detail').length).toBeGreaterThan(before.detail);
      expect(mockFake.callsOf('timeline').length).toBeGreaterThan(before.timeline);
    });
    expect(screen.queryByTestId(`conversation-row-${first.id}`)).toBeNull();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    expect(mockFake.callsOf('read')).toHaveLength(1);

    await act(async () => releases.forEach((release) => release()));
    expect(await screen.findByTestId(`message-${uuid(1009)}`)).toBeTruthy();
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(2));
    expect(mockFake.callsOf('read').map((call) => call.throughMessageId)).toEqual([
      uuid(1001),
      uuid(1009),
    ]);
  });

  it('marks through the newest message again after a newer one arrives, and never through the older one', async () => {
    const { first } = seedWorkspace();
    await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(1));

    // A newer customer message lands on the server and the thread is unread again.
    const record = mockFake.workspaces
      .get(WORKSPACE_A)!
      .find((entry) => entry.item.id === first.id)!;
    record.messages.push(buildMessage(9, first.id, { content: 'Newer' }));
    record.item = { ...record.item, unreadCount: 1 };
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(mockFake.callsOf('read')).toHaveLength(2));
    expect(mockFake.callsOf('read').map((call) => call.throughMessageId)).toEqual([
      uuid(1001),
      uuid(1009),
    ]);
  });
});

describe('a refusal belongs to the identity, not to one mount of it', () => {
  // Takes the session through a temporary loss of readiness and back, for the same session, user and workspace.
  async function blinkSession(rerender: (ui: React.ReactElement) => void | Promise<void>) {
    mockSessionRefetching = true;
    await rerender(<InboxHome />);
    mockSessionRefetching = false;
    await rerender(<InboxHome />);
  }

  it('keeps a real 401 latched across a refetch of the same session, without reading again', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);
    mockFake.failNext('list', 1, 401, 'unauthorized');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    const calls = mockFake.calls.length;

    await blinkSession(rerender);
    await act(async () => {});

    expect(screen.getByTestId('inbox-access-changed')).toBeTruthy();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(mockFake.calls).toHaveLength(calls);
  });

  it('keeps a refusal latched across a loss and return of the workspace selection', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);
    mockFake.failNext('list', 1, 403, 'forbidden');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();

    mockSelectionReady = false;
    await rerender(<InboxHome />);
    mockSelectionReady = true;
    await rerender(<InboxHome />);

    expect(screen.getByTestId('inbox-access-changed')).toBeTruthy();
  });

  it('closes the current mount when a late 401 from an older mount of the same identity lands after recovery', async () => {
    const { first } = seedWorkspace();
    const release = mockFake.hold('list');
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(1));

    await blinkSession(rerender);
    // The new mount of the same identity reads fresh while the first mount's request is still in flight.
    await screen.findByTestId(`conversation-row-${first.id}`);

    mockFake.failNext('list', 1, 401, 'unauthorized');
    await act(async () => release());

    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('ignores a late 401 that belongs to a previous identity', async () => {
    const { first } = seedWorkspace();
    const release = mockFake.hold('list');
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(1));

    mockUserId = 'user-seller-2';
    await rerender(<InboxHome />);
    await screen.findByTestId(`conversation-row-${first.id}`);

    mockFake.failNext('list', 1, 401, 'unauthorized');
    await act(async () => release());
    await act(async () => {});

    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.getByTestId(`conversation-row-${first.id}`)).toBeTruthy();
  });

  it('still reopens for a different session of the same user after a refusal', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByTestId(`conversation-row-${first.id}`);
    mockFake.failNext('list', 1, 401, 'unauthorized');
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeTruthy();

    await blinkSession(rerender);
    expect(screen.getByTestId('inbox-access-changed')).toBeTruthy();
    mockSessionId = 'session-2';
    await rerender(<InboxHome />);

    expect(await screen.findByTestId(`conversation-row-${first.id}`)).toBeTruthy();
  });

  it('retires the mount and its private cache on a blink, so the new mount starts from fresh reads', async () => {
    const { first } = seedWorkspace();
    const { rerender } = await render(<InboxHome />, { wrapper: Wrapper });
    await openFirstThread(first.id);
    const listCalls = mockFake.callsOf('list').length;

    mockSessionRefetching = true;
    await rerender(<InboxHome />);
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expectNoContactOrMessages();
    mockSessionRefetching = false;
    const release = mockFake.hold('list');
    await rerender(<InboxHome />);

    await waitFor(() => expect(mockFake.callsOf('list').length).toBeGreaterThan(listCalls));
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(screen.queryByTestId('conversation-detail')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
  });
});
