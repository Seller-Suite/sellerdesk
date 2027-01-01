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
  uuid,
} from '../../utils/fakeInboxServer';

const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

const mockWorkspaceId = uuid(7101);
const WORKSPACE_A = mockWorkspaceId;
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

// Seeds fixture rows shaped like the read projection (not produced by a real event here): two waiting on the seller, one resolved, one answered.
function seedProjection() {
  const waiting = buildConversation(1, {
    customer: { id: uuid(300), displayName: 'Asha Rao' },
    lastMessagePreview: 'Is the blue kurta in stock?',
    sortAt: '2026-12-30T11:00:00.000Z',
    unreadCount: 2,
  });
  const instagramFlagged = buildConversation(2, {
    channelType: 'instagram',
    contact: { id: uuid(202), displayName: 'Bela Shah', handle: 'bela.shah', phone: null },
    lastMessagePreview: 'Can you hold the red one?',
    needsActionReason: 'manual',
    sortAt: '2026-12-30T10:00:00.000Z',
    unreadCount: 0,
  });
  const resolved = buildConversation(3, {
    contact: { id: uuid(203), displayName: 'Chitra Nair', handle: null, phone: null },
    lastMessagePreview: 'Thanks, received',
    needsAction: false,
    needsActionReason: null,
    sortAt: '2026-12-30T09:00:00.000Z',
    status: 'resolved',
    unreadCount: 0,
  });
  const answered = buildConversation(4, {
    channelType: 'instagram',
    contact: { id: uuid(204), displayName: 'Dev Iyer', handle: 'dev.iyer', phone: null },
    lastMessagePreview: 'Shipped today',
    needsAction: false,
    needsActionReason: null,
    sortAt: '2026-12-30T08:00:00.000Z',
    unreadCount: 0,
  });
  for (const [item, text] of [
    [waiting, 'Is the blue kurta in stock?'],
    [instagramFlagged, 'Can you hold the red one?'],
    [resolved, 'Thanks, received'],
    [answered, 'Shipped today'],
  ] as const) {
    mockFake.addConversation(WORKSPACE_A, {
      item,
      messages: [buildMessage(Number(item.id.slice(-4)), item.id, { content: text })],
    });
  }
  return { waiting, instagramFlagged, resolved, answered };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFake = createFakeInbox();
  Dimensions.set({ window: WIDE, screen: WIDE });
  setAppState('active');
});
afterAll(() => Dimensions.set({ window: NARROW, screen: NARROW }));

describe('Inbox read projection presentation', () => {
  it('shows both channels with text signals and the four server counts, and marks only rows waiting on the seller', async () => {
    const rows = seedProjection();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');

    // One unfiltered list mixes WhatsApp and Instagram; each row names its channel without relying on colour.
    const row = (id: string) => screen.getByTestId(`conversation-row-${id}`);
    expect(within(row(rows.waiting.id)).getByLabelText('WhatsApp')).toBeOnTheScreen();
    expect(within(row(rows.instagramFlagged.id)).getByLabelText('Instagram')).toBeOnTheScreen();
    expect(within(row(rows.resolved.id)).getByLabelText('WhatsApp')).toBeOnTheScreen();
    expect(within(row(rows.answered.id)).getByLabelText('Instagram')).toBeOnTheScreen();

    // Needs Action is a text marker and part of the row's accessible name; resolved and answered rows carry none.
    for (const flagged of [rows.waiting, rows.instagramFlagged]) {
      expect(screen.getByTestId(`conversation-needs-action-${flagged.id}`)).toHaveTextContent(
        'Needs action'
      );
      expect(row(flagged.id).props.accessibilityLabel).toContain('needs action');
    }
    for (const quiet of [rows.resolved, rows.answered]) {
      expect(screen.queryByTestId(`conversation-needs-action-${quiet.id}`)).toBeNull();
      expect(row(quiet.id).props.accessibilityLabel).not.toContain('needs action');
    }

    // All four tab names carry the server counts, including the two that no other test reads.
    expect(screen.getByRole('tab', { name: /All.*4/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Unread.*1/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Needs Action.*2/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Resolved.*1/ })).toBeOnTheScreen();
  });

  it('asks the server for the Needs Action and Resolved views and shows only what it returns, keeping every count', async () => {
    const rows = seedProjection();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Asha Rao');

    await fireEvent.press(screen.getByRole('tab', { name: /Needs Action/ }));
    await waitFor(() =>
      expect(mockFake.callsOf('list').at(-1)).toMatchObject({
        tab: 'needs_action',
        workspaceId: WORKSPACE_A,
      })
    );
    await waitFor(() => expect(screen.queryByText('Chitra Nair')).toBeNull());
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.getByText('Bela Shah')).toBeOnTheScreen();
    expect(screen.queryByText('Dev Iyer')).toBeNull();
    expect(screen.getByRole('tab', { name: /All.*4/ })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('tab', { name: /Resolved/ }));
    expect(await screen.findByText('Chitra Nair')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
    expect(mockFake.callsOf('list').at(-1)).toMatchObject({ tab: 'resolved' });
    expect(screen.queryByTestId(`conversation-needs-action-${rows.resolved.id}`)).toBeNull();
  });

  it('follows a projected reopen on refresh: the row gains the marker and leaves the Resolved view', async () => {
    const rows = seedProjection();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Chitra Nair');
    expect(screen.queryByTestId(`conversation-needs-action-${rows.resolved.id}`)).toBeNull();

    // The server projection, not the client, reopens a resolved thread when the customer writes again.
    Object.assign(rows.resolved, {
      status: 'open',
      needsAction: true,
      needsActionReason: 'customer_waiting',
      unreadCount: 1,
      lastMessagePreview: 'One more question',
      sortAt: '2026-12-30T12:00:00.000Z',
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));

    expect(
      await screen.findByTestId(`conversation-needs-action-${rows.resolved.id}`)
    ).toHaveTextContent('Needs action');
    expect(screen.getByRole('tab', { name: /Resolved.*0/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Needs Action.*3/ })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: /Unread.*2/ })).toBeOnTheScreen();
  });

  it('opens an Instagram thread through the same detail and timeline reads as WhatsApp', async () => {
    const rows = seedProjection();
    await render(<InboxHome />, { wrapper: Wrapper });
    await screen.findByText('Bela Shah');

    await fireEvent.press(screen.getByTestId(`conversation-row-${rows.instagramFlagged.id}`));
    await waitFor(() => expect(mockFake.callsOf('detail')).toHaveLength(1));
    expect(mockFake.callsOf('detail')[0]).toMatchObject({
      workspaceId: WORKSPACE_A,
      conversationId: rows.instagramFlagged.id,
    });
    expect(mockFake.callsOf('timeline')[0]).toMatchObject({
      workspaceId: WORKSPACE_A,
      conversationId: rows.instagramFlagged.id,
    });
    expect((await screen.findAllByText('Can you hold the red one?')).length).toBeGreaterThan(0);
  });
});
