import { InboxHome } from '@/inbox/inboxHome';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const mockWorkspaceId = uuid(7301);
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };
const NARROW = { width: 393, height: 852, scale: 1, fontScale: 1 };

const mockButtons = new Map<string, () => void>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      if (props.label && props.onPress) mockButtons.set(props.label, props.onPress as () => void);
      return React.createElement(actual.Button, props);
    },
  };
});
let mockFake = createFakeInbox();
let mockPermissions = ['inbox.read', 'inbox.reply'];
let mockEpoch = 1;
let mockFocused = true;
let mockConnection: number | null = 1;
const mockListeners = new Set<() => void>();
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener: (_event: string, listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
};
const mockConnectionProof = {
  getSnapshot: () => mockConnection,
  subscribe: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
};
let mockSelection = {
  workspaceId: mockWorkspaceId,
  permissionFingerprint: mockPermissions.join(','),
  authority: { userId: 'user-seller-1', sessionId: 'session-1', client: mockFake.client },
  generation: 1,
};
const mockSelectionProof = {
  getSnapshot: () => mockSelection,
  subscribe: mockConnectionProof.subscribe,
};
let mockRoot: {
  proof: {
    authority: { kind: 'signed-in'; userId: string; sessionId: string };
    access: { canUseWorkspace: boolean };
    epoch: number;
    identityEpoch: number;
  };
  isCurrent: (proof: { epoch: number }) => boolean;
};
jest.mock('@/auth/rootSessionDispatch', () => ({ useRootSessionDispatch: () => mockRoot }));
jest.mock('@/providers/queryProvider', () => ({
  useNativeConnectionProof: () => mockConnectionProof,
}));

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: {
      id: mockWorkspaceId,
      timezone: 'Asia/Kolkata',
      permissions: mockPermissions,
    },
    isSelectionReady: true,
    selectionProof: mockSelectionProof,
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
  useNavigation: () => mockNavigation,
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

// Seeds one named open thread and opens it in the mounted inbox.
async function openThread(status: 'open' | 'resolved' | 'snoozed' = 'open', strict = false) {
  mockSelection = {
    workspaceId: mockWorkspaceId,
    permissionFingerprint: mockPermissions.join(','),
    authority: { userId: 'user-seller-1', sessionId: 'session-1', client: mockFake.client },
    generation: mockEpoch,
  };
  mockFake.setCapabilityPermissions(mockPermissions);
  const item = buildConversation(1, {
    customer: { id: uuid(300), displayName: 'Asha Rao' },
    lastMessagePreview: 'Is the blue kurta in stock?',
    status,
    unreadCount: 0,
    needsAction: false,
  });
  mockFake.addConversation(mockWorkspaceId, {
    item,
    messages: [buildMessage(1, item.id, { content: 'Is the blue kurta in stock?' })],
  });
  await render(
    strict ? (
      <StrictMode>
        <InboxHome />
      </StrictMode>
    ) : (
      <InboxHome />
    ),
    { wrapper: Wrapper }
  );
  await fireEvent.press(await screen.findByTestId(`conversation-row-${item.id}`));
  await waitFor(() => {
    if (strict) expect(mockFake.callsOf('timeline').length).toBeGreaterThan(0);
    else expect(mockFake.callsOf('timeline')).toHaveLength(1);
  });
  return item;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockButtons.clear();
  mockFake = createFakeInbox();
  mockPermissions = ['inbox.read', 'inbox.reply'];
  mockConnection = 1;
  mockFocused = true;
  mockEpoch = 1;
  mockRoot = {
    proof: {
      authority: { kind: 'signed-in', userId: 'user-seller-1', sessionId: 'session-1' },
      access: { canUseWorkspace: true },
      epoch: mockEpoch,
      identityEpoch: 1,
    },
    isCurrent: (proof) => proof.epoch === mockEpoch,
  };
  Dimensions.set({ window: WIDE, screen: WIDE });
  onlineManager.setOnline(true);
  setAppState('active');
});
afterAll(() => Dimensions.set({ window: NARROW, screen: NARROW }));

describe('the seller resolves, reopens and marks a conversation unread', () => {
  it('resolves an open thread through the server, shows it resolved and then reopens it', async () => {
    const item = await openThread();
    expect(await screen.findByTestId('conversation-actions')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Resolve' }));
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeOnTheScreen();
    expect(mockFake.callsOf('status')).toEqual([
      expect.objectContaining({ conversationId: item.id, status: 'resolved' }),
    ]);
    expect(screen.getAllByText(/Resolved/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Reopen' }));
    expect(await screen.findByRole('button', { name: 'Resolve' })).toBeOnTheScreen();
    expect(mockFake.callsOf('status')).toHaveLength(2);
    expect(mockFake.callsOf('status')[1]).toEqual(expect.objectContaining({ status: 'open' }));
  });

  it('offers Reopen, not Resolve, on a resolved thread', async () => {
    await openThread('resolved');
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('offers no status action on a snoozed thread, only Mark unread', async () => {
    await openThread('snoozed');
    expect(await screen.findByRole('button', { name: 'Mark unread' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
  });

  it('marks unread, leaves the thread and does not read it again', async () => {
    const item = await openThread();
    await fireEvent.press(await screen.findByRole('button', { name: 'Mark unread' }));

    await waitFor(() => expect(screen.queryByTestId('conversation-detail')).toBeNull());
    expect(mockFake.callsOf('unread')).toEqual([
      expect.objectContaining({ conversationId: item.id }),
    ]);
    await waitFor(() =>
      expect(screen.getByTestId(`conversation-row-${item.id}`)).toBeOnTheScreen()
    );
    expect(mockFake.workspaces.get(mockWorkspaceId)![0]!.item.unreadCount).toBe(1);
    expect(mockFake.callsOf('read')).toHaveLength(0);
  });

  it('shows no action to a member without the reply permission', async () => {
    mockPermissions = ['inbox.read'];
    await openThread();
    expect((await screen.findAllByText('Asha Rao')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('conversation-actions')).toBeNull();
    expect(mockFake.callsOf('status')).toHaveLength(0);
  });

  it('says so when an action fails and changes nothing', async () => {
    await openThread();
    mockFake.failNext('status', 1, 500, 'internal_error');
    await fireEvent.press(await screen.findByRole('button', { name: 'Resolve' }));

    expect(
      await screen.findByText('Could not update this conversation. Try again.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
  });

  it.each([
    [403, 'forbidden'],
    [401, 'unauthorized'],
    [404, 'workspace_not_found'],
  ])('hides the inbox when the server refuses the action with %s %s', async (status, code) => {
    await openThread();
    mockFake.failNext('status', 1, status, code);
    await fireEvent.press(await screen.findByRole('button', { name: 'Resolve' }));

    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('closes the thread when the server says it no longer exists', async () => {
    await openThread();
    mockFake.failNext('unread', 1, 404, 'conversation_not_found');
    await fireEvent.press(await screen.findByRole('button', { name: 'Mark unread' }));

    await waitFor(() => expect(screen.queryByTestId('conversation-detail')).toBeNull());
    expect(await screen.findByText('That conversation is no longer available.')).toBeOnTheScreen();
  });

  it('sends nothing while the device is offline', async () => {
    await openThread();
    await screen.findByRole('button', { name: 'Resolve' });
    await act(async () => onlineManager.setOnline(false));

    await waitFor(() => expect(screen.queryByTestId('conversation-actions')).toBeNull());
    expect(mockFake.callsOf('status')).toHaveLength(0);
    expect(mockFake.callsOf('unread')).toHaveLength(0);
  });
});

describe('command opening retirement and single flight', () => {
  it('accepts at most one same-tick command, and rejects a retained action after status changes', async () => {
    await openThread();
    await screen.findByRole('button', { name: 'Resolve' });
    const kept = mockButtons.get('Resolve')!;
    const release = mockFake.hold('status');
    await act(async () => {
      kept();
      kept();
    });
    await waitFor(() => expect(mockFake.callsOf('status')).toHaveLength(1));
    await act(async () => release());
    await screen.findByRole('button', { name: 'Reopen' });
    await act(async () => kept());
    expect(mockFake.callsOf('status')).toHaveLength(1);
  });

  it('does not dispatch retained actions following a synchronous focus ABA', async () => {
    const item = await openThread();
    await screen.findByRole('button', { name: 'Resolve' });
    const kept = mockButtons.get('Resolve')!;
    await act(async () => {
      mockFocused = false;
      mockListeners.forEach((listener) => listener());
      mockFocused = true;
      mockListeners.forEach((listener) => listener());
      kept();
    });
    expect(mockFake.callsOf('status')).toHaveLength(0);
    await fireEvent.press(await screen.findByTestId(`conversation-row-${item.id}`));
    await fireEvent.press(await screen.findByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(mockFake.callsOf('status')).toHaveLength(1));
    expect(mockFake.callsOf('status')[0]).toHaveProperty('expectedMemberId', uuid(900));
  });

  it('never closes the replacement thread on a late Mark unread completion', async () => {
    const item = await openThread();
    const release = mockFake.hold('unread');
    await fireEvent.press(await screen.findByRole('button', { name: 'Mark unread' }));
    await waitFor(() => expect(mockFake.callsOf('unread')).toHaveLength(1));
    await act(async () => {
      mockFocused = false;
      mockListeners.forEach((listener) => listener());
      mockFocused = true;
      mockListeners.forEach((listener) => listener());
    });
    await fireEvent.press(await screen.findByTestId(`conversation-row-${item.id}`));
    await screen.findByRole('button', { name: 'Resolve' });
    await act(async () => release());
    expect(screen.getByTestId('conversation-detail')).toBeOnTheScreen();
  });
});

describe('fresh member proof following authoritative connection recovery', () => {
  it('refuses an otherwise coherent member rebind on the same auth identity', async () => {
    await openThread();
    await screen.findByRole('button', { name: 'Resolve' });
    const kept = mockButtons.get('Resolve')!;
    const priorReads = mockFake.callsOf('capabilities').length;
    await act(async () => {
      mockConnection = null;
      mockListeners.forEach((listener) => listener());
      mockFake.setServerMember(uuid(901));
      mockConnection = 2;
      mockListeners.forEach((listener) => listener());
      kept();
    });
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(mockFake.callsOf('status')).toHaveLength(0);
    expect(mockFake.callsOf('capabilities').length).toBeGreaterThan(priorReads);
  });
});

it('closes just the current opening when a newer detail read settles during an in-flight Mark unread', async () => {
  const item = await openThread();
  const release = mockFake.hold('unread');
  await fireEvent.press(await screen.findByRole('button', { name: 'Mark unread' }));
  await waitFor(() => expect(mockFake.callsOf('unread')).toHaveLength(1));
  const record = mockFake.workspaces
    .get(mockWorkspaceId)!
    .find((entry) => entry.item.id === item.id)!;
  record.item = { ...record.item, lastMessagePreview: 'Fresh preview from server' };
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(mockFake.callsOf('detail').length).toBeGreaterThan(1));
  await act(async () => release());
  await waitFor(() => expect(screen.queryByTestId('conversation-detail')).toBeNull());
  expect(mockFake.callsOf('read')).toHaveLength(0);
});

it('re-registers a command under StrictMode and after a same-root connection replay', async () => {
  await openThread('open', true);
  await fireEvent.press(await screen.findByRole('button', { name: 'Resolve' }));
  await screen.findByRole('button', { name: 'Reopen' });
  expect(mockFake.callsOf('status')).toHaveLength(1);
  const kept = mockButtons.get('Reopen')!;

  await act(async () => {
    mockConnection = null;
    mockListeners.forEach((listener) => listener());
    mockConnection = 2;
    mockListeners.forEach((listener) => listener());
    kept();
  });
  // The same root restores the selected thread, but only the new child opening
  // may dispatch. The retired callback must stay inactive even after replay.
  await screen.findByRole('button', { name: 'Reopen' });
  await act(async () => kept());
  expect(mockFake.callsOf('status')).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Reopen' }));
  await screen.findByRole('button', { name: 'Resolve' });
  expect(mockFake.callsOf('status')).toHaveLength(2);
});
