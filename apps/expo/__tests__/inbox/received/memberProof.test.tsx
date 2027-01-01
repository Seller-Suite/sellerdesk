import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  MEMBER_ID,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const mockWorkspaceId = uuid(7201);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

let mockFake = createFakeInbox();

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
    selectedWorkspace: {
      id: mockWorkspaceId,
      timezone: 'Asia/Kolkata',
      permissions: ['inbox.read', 'inbox.reply'],
    },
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

// Mounts the real inbox under a fresh query cache that keeps nothing between tests.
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

// Seeds the workspace with one named customer thread.
function seed() {
  const item = buildConversation(1, {
    customer: { id: uuid(300), displayName: 'Asha Rao' },
    lastMessagePreview: 'Is the blue kurta in stock?',
    sortAt: '2026-12-30T11:00:00.000Z',
    unreadCount: 1,
  });
  mockFake.addConversation(mockWorkspaceId, {
    item,
    messages: [buildMessage(1, item.id, { content: 'Is the blue kurta in stock?' })],
  });
  return item;
}

const CONVERSATION_READS = ['list', 'search', 'detail', 'timeline'];
const conversationReadCount = () =>
  CONVERSATION_READS.reduce((sum, kind) => sum + mockFake.callsOf(kind).length, 0);

beforeEach(() => {
  jest.clearAllMocks();
  mockFake = createFakeInbox();
  Dimensions.set({ window: WIDE, screen: WIDE });
  onlineManager.setOnline(true);
  setAppState('active');
});
afterAll(() => Dimensions.set({ window: NARROW, screen: NARROW }));

describe('the Inbox proves which member the session is before it reads', () => {
  it('reads nothing until the server answers, then names that member on the list, thread and search', async () => {
    const item = seed();
    const release = mockFake.hold('capabilities');
    await render(<InboxHome />, { wrapper: Wrapper });

    expect(await screen.findByTestId('inbox-loading')).toBeOnTheScreen();
    await waitFor(() => expect(mockFake.callsOf('capabilities')).toHaveLength(1));
    expect(conversationReadCount()).toBe(0);
    expect(screen.queryByText('Asha Rao')).toBeNull();

    await act(async () => release());
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId(`conversation-row-${item.id}`));
    await waitFor(() => expect(mockFake.callsOf('timeline')).toHaveLength(1));
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'kurta');
    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(mockFake.callsOf('search')).toHaveLength(1));

    for (const kind of CONVERSATION_READS) {
      const calls = mockFake.callsOf(kind);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call.expectedMemberId).toBe(MEMBER_ID);
    }
    expect(mockFake.callsOf('capabilities')).toHaveLength(1);
  });

  it.each([
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
    [401, 'unauthorized'],
  ])(
    'shows access changed and reads nothing when the proof is refused with %s %s',
    async (status, code) => {
      seed();
      mockFake.failNext('capabilities', 1, status, code);
      await render(<InboxHome />, { wrapper: Wrapper });

      expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
      expect(screen.queryByText('Asha Rao')).toBeNull();
      expect(conversationReadCount()).toBe(0);
    }
  );

  it('offers a retry when the proof cannot be reached, and reads only after it succeeds', async () => {
    seed();
    mockFake.networkFailNext('capabilities');
    await render(<InboxHome />, { wrapper: Wrapper });

    expect(await screen.findByTestId('inbox-member-proof-error')).toBeOnTheScreen();
    expect(conversationReadCount()).toBe(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();
    expect(mockFake.callsOf('capabilities')).toHaveLength(2);
  });

  it('refuses a proof that does not grant inbox.read in this workspace', async () => {
    seed();
    mockFake.setCapabilityPermissions(['orders.read']);
    await render(<InboxHome />, { wrapper: Wrapper });

    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(conversationReadCount()).toBe(0);
  });

  it('hides everything private once the server resolves the session to another member', async () => {
    seed();
    await render(<InboxHome />, { wrapper: Wrapper });
    expect(await screen.findByText('Asha Rao')).toBeOnTheScreen();

    mockFake.setServerMember(uuid(901));
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    const before = conversationReadCount();
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(conversationReadCount()).toBe(before);
    expect(screen.getByTestId('inbox-access-changed')).toBeOnTheScreen();
  });

  it('re-proves the same member after a brief outage without losing the open thread', async () => {
    const item = seed();
    await render(<InboxHome />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${item.id}`));
    expect((await screen.findAllByText('Is the blue kurta in stock?')).length).toBeGreaterThan(0);

    await act(async () => onlineManager.setOnline(false));
    await act(async () => onlineManager.setOnline(true));

    expect((await screen.findAllByText('Asha Rao')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('received-inbox')).toBeOnTheScreen();
    expect(mockFake.callsOf('capabilities')).toHaveLength(2);
    for (const call of mockFake.calls.filter((entry) => CONVERSATION_READS.includes(entry.kind)))
      expect(call.expectedMemberId).toBe(MEMBER_ID);
  });
});
