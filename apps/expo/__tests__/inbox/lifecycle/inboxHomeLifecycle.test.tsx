import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { InboxHome } from '@/inbox/inboxHome';
import { getPermissionFingerprint } from '@/inbox/lifecycle/utils';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import { buildRosterChannel, withChannelRoster } from '../../utils/fakeChannelRoster';
import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  setAppState,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WORKSPACE_B = uuid(7002);
const PERMISSIONS = ['inbox.read'];

function fakeInbox() {
  const source = createFakeInbox();
  return {
    ...source,
    ...withChannelRoster(source, {
      [WORKSPACE_A]: [buildRosterChannel(100)],
      [WORKSPACE_B]: [buildRosterChannel(101)],
    }),
    holdList: source.hold,
    failList: source.failNext,
  };
}

// A small external store lets the test drive the route focus and the document visibility the way the host does.
function createFlag(initial: boolean) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: boolean) {
      value = next;
      listeners.forEach((listener) => listener());
    },
  };
}

let mockFake = fakeInbox();
let mockWorkspace: { id: string; timezone: string; permissions: string[] } | undefined;
let mockSelectionReady = true;
let mockUserId: string | undefined = 'user-seller-1';
let mockSessionId = 'session-1';
let mockSelection = createWorkspaceSelectionProof();
let mockFocus = createFlag(true);
let mockVisible = createFlag(true);

const mockAuthority = createInboxAuthorityFixture({
  readSession: () => jest.requireMock('@/lib/authClient').authClient.useSession(),
  readWorkspace: () => jest.requireMock('@/shell/workspaceContext').useWorkspaceContext(),
  readClient: () => mockFake.client,
});
const mockNavigation = {
  isFocused: () => mockFocus.get(),
  addListener: (_event: string, listener: () => void) => mockFocus.subscribe(listener),
};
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
    selectionProof: mockSelection.proof,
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
jest.mock('expo-router', () => {
  const { useSyncExternalStore: useExternal } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useIsFocused: () => useExternal(mockFocus.subscribe, mockFocus.get),
    useNavigation: () => mockNavigation,
  };
});
jest.mock('@/inbox/lifecycle/appVisibility', () => ({
  createInboxAppVisibilityProof: () => ({
    read: () => mockVisible.get(),
    subscribe: (listener: () => void) => mockVisible.subscribe(listener),
  }),
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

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

// Commits the provider's selection proof for the current actor, as the real workspace provider does after it settles.
function commitSelection(workspaceId: string, permissions: string[] = PERMISSIONS) {
  mockSelection.commit(workspaceId, getPermissionFingerprint(permissions), {
    userId: mockUserId ?? '',
    sessionId: mockSessionId,
    client: mockFake.client,
  });
}

function selectWorkspace(id: string) {
  mockWorkspace = { id, timezone: 'Asia/Kolkata', permissions: PERMISSIONS };
}

// Counts the reads of the surfaces one active refresh covers.
function reads() {
  return {
    list: mockFake.callsOf('list').length,
    search: mockFake.callsOf('search').length,
    detail: mockFake.callsOf('detail').length,
    timeline: mockFake.callsOf('timeline').length,
    channels: mockFake.callsOf('channels').length,
  };
}

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function mountInbox() {
  const result = await render(
    <Wrapper>
      <InboxHome />
    </Wrapper>
  );
  return result;
}

async function openFirstThread() {
  await screen.findByText('First row');
  await fireEvent.press(screen.getByRole('button', { name: /First row/ }));
  await screen.findByText('Message 2');
}

const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const WIDE = { width: 1280, height: 900, scale: 1, fontScale: 1 };

const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
beforeEach(() => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  jest.useFakeTimers();
  onlineManager.setOnline(true);
  setAppState('active');
  Dimensions.set({ window: WIDE, screen: WIDE });
  mockFake = fakeInbox();
  mockFake.setCapabilityPermissions(PERMISSIONS);
  mockSelectionReady = true;
  mockUserId = 'user-seller-1';
  mockSessionId = 'session-1';
  mockSelection = createWorkspaceSelectionProof();
  mockFocus = createFlag(true);
  mockVisible = createFlag(true);
  selectWorkspace(WORKSPACE_A);
  mockFake.addConversation(WORKSPACE_A, {
    item: buildConversation(1, {
      lastMessagePreview: 'First row',
      sortAt: '2026-12-30T11:00:00.000Z',
      unreadCount: 1,
    }),
    messages: [buildMessage(1, uuid(1)), buildMessage(2, uuid(1))],
  });
  mockFake.addConversation(WORKSPACE_A, {
    item: buildConversation(2, {
      lastMessagePreview: 'Second row',
      sortAt: '2026-12-30T10:00:00.000Z',
    }),
  });
  mockFake.addConversation(WORKSPACE_B, {
    item: buildConversation(3, { lastMessagePreview: 'Other workspace row' }),
  });
});
afterEach(() => {
  jest.useRealTimers();
  if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
  else Reflect.deleteProperty(globalThis, 'navigator');
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
});

describe('native does not poll without lifecycle integration', () => {
  it('never polls on a device, but fresh visibility recovery re-proves and reads once', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    const before = reads();
    await act(async () => mockVisible.set(false));
    await act(async () => mockVisible.set(true));
    await screen.findByText('First row');
    const fresh = reads();
    expect(fresh.list).toBe(before.list + 1);
    expect(fresh.channels).toBe(before.channels + 1);
    await advance(120_000);
    expect(reads()).toEqual(fresh);
  });
});

describe('web active lifecycle', () => {
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
  });

  it('refuses missing actor authority and does not read or display cached rows after retirement', async () => {
    mockSelection.commit(WORKSPACE_A, 'inbox.read', null);
    await mountInbox();
    await advance(60_000);
    expect(reads().list).toBe(0);
    expect(screen.queryByText('First row')).toBeNull();
    await act(async () => commitSelection(WORKSPACE_A));
    await screen.findByText('First row');
    const before = reads();
    await act(async () => mockSelection.retire());
    expect(screen.queryByText('First row')).toBeNull();
    await advance(60_000);
    expect(reads()).toEqual(before);
    await act(async () => commitSelection(WORKSPACE_A));
    await screen.findByText('First row');
    expect(reads().list).toBeGreaterThan(before.list);
  });

  it('refreshes list, open thread detail, timeline page one, counts and roster once per 20 seconds', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await openFirstThread();
    await waitFor(() => expect(reads().channels).toBeGreaterThanOrEqual(1));
    // Waiting for the UI consumes fake time, so assert per full window rather than against an assumed phase.
    for (let window = 1; window <= 3; window += 1) {
      const before = reads();
      await advance(20_000);
      await waitFor(() =>
        expect(reads()).toEqual({
          ...before,
          list: before.list + 1,
          detail: before.detail + 1,
          timeline: before.timeline + 1,
          channels: before.channels + 1,
        })
      );
    }
    const settled = reads();
    await advance(5_000);
    expect(reads()).toEqual(settled);
    expect(mockFake.callsOf('list').at(-1)?.cursor).toBeUndefined();
    expect(mockFake.callsOf('timeline').at(-1)?.cursor).toBeUndefined();
  });

  it('does not read before the provider commits its selection, then starts under that exact selection', async () => {
    await mountInbox();
    await advance(60_000);
    expect(reads()).toEqual({ list: 0, search: 0, detail: 0, timeline: 0, channels: 0 });
    await act(async () => {
      commitSelection(WORKSPACE_A);
    });
    await screen.findByText('First row');
    expect(mockFake.callsOf('list').every((call) => call.workspaceId === WORKSPACE_A)).toBe(true);
  });

  it('pauses while hidden, unfocused or offline and refreshes each surface exactly once when it returns', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await openFirstThread();
    await waitFor(() => expect(reads().channels).toBe(1));
    for (const pause of [
      { off: () => mockVisible.set(false), on: () => mockVisible.set(true) },
      { off: () => mockFocus.set(false), on: () => mockFocus.set(true) },
      { off: () => onlineManager.setOnline(false), on: () => onlineManager.setOnline(true) },
    ]) {
      await act(async () => {
        pause.off();
        await jest.advanceTimersByTimeAsync(1);
      });
      const paused = reads();
      await advance(100_000);
      expect(reads()).toEqual(paused);
      await act(async () => {
        pause.on();
        await jest.advanceTimersByTimeAsync(1_000);
      });
      expect(await screen.findByText('First row')).toBeOnTheScreen();
      await waitFor(() =>
        expect(reads()).toEqual({
          ...paused,
          list: paused.list + 1,
          detail: paused.detail + 1,
          timeline: paused.timeline + 1,
          channels: paused.channels + 1,
        })
      );
      await advance(5_000);
      expect(reads().list).toBe(paused.list + 1);
    }
  });

  it('coalesces a simultaneous return of visibility, focus and connectivity into one refresh', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await openFirstThread();
    await waitFor(() => expect(reads().channels).toBe(1));
    await act(async () => {
      mockVisible.set(false);
      mockFocus.set(false);
      onlineManager.setOnline(false);
      await jest.advanceTimersByTimeAsync(1);
    });
    const paused = reads();
    await advance(60_000);
    expect(reads()).toEqual(paused);
    await act(async () => {
      mockVisible.set(true);
      mockFocus.set(true);
      onlineManager.setOnline(true);
      await jest.advanceTimersByTimeAsync(1_000);
    });
    await screen.findByText('First row');
    await waitFor(() =>
      expect(reads()).toEqual({
        ...paused,
        list: paused.list + 1,
        detail: paused.detail + 1,
        timeline: paused.timeline + 1,
        channels: paused.channels + 1,
      })
    );
  });

  it('retires a stale selection synchronously and follows a workspace switch under a new visit', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    const beforeRetire = mockFake.callsOf('list').length;
    await act(async () => {
      mockSelection.retire();
      await jest.advanceTimersByTimeAsync(60_000);
    });
    expect(mockFake.callsOf('list')).toHaveLength(beforeRetire);
    selectWorkspace(WORKSPACE_B);
    await act(async () => {
      commitSelection(WORKSPACE_B);
    });
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    await screen.findByText('Other workspace row');
    const afterSwitch = mockFake.callsOf('list').filter((call) => call.workspaceId === WORKSPACE_A);
    await advance(40_000);
    expect(
      mockFake.callsOf('list').filter((call) => call.workspaceId === WORKSPACE_A)
    ).toHaveLength(afterSwitch.length);
    expect(mockFake.callsOf('list').filter((call) => call.workspaceId === WORKSPACE_B).length).toBe(
      3
    );
  });

  it('keeps a refreshing visit from a different committed actor from polling', async () => {
    mockSelection.commit(WORKSPACE_A, getPermissionFingerprint(PERMISSIONS), {
      userId: 'someone-else',
      sessionId: mockSessionId,
      client: mockFake.client,
    });
    await mountInbox();
    await advance(60_000);
    expect(reads().list).toBe(0);
  });

  it('retires the previous session and polls the new visit only once per interval', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    mockSessionId = 'session-2';
    await act(async () => {
      commitSelection(WORKSPACE_A);
    });
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    await screen.findByText('First row');
    const base = reads();
    await advance(20_000);
    await waitFor(() => expect(reads().list).toBe(base.list + 1));
    await advance(1_000);
    expect(reads().list).toBe(base.list + 1);
  });

  it('latches a late same-auth refusal for the identity and never reopens it on regained readiness', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    const release = mockFake.holdList('list');
    mockFake.failList('list', 1, 403, 'forbidden');
    await advance(20_000);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await screen.findByTestId('inbox-access-changed');
    const denied = reads();
    mockSelectionReady = false;
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    mockSelectionReady = true;
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    await advance(120_000);
    expect(reads()).toEqual(denied);
    expect(screen.queryByText('First row')).toBeNull();
  });

  it('polls the applied unread tab and private search by POST, with no term in any GET and no newer draft', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    await fireEvent.press(screen.getByRole('tab', { name: /Unread/ }));
    await waitFor(() => expect(mockFake.callsOf('list').at(-1)?.tab).toBe('unread'));
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'First row');
    await fireEvent.press(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(reads().search).toBe(1));
    await fireEvent.changeText(screen.getByLabelText('Search conversations'), 'Second row');
    await advance(20_000);
    await waitFor(() => expect(reads().search).toBe(2));
    expect(mockFake.callsOf('search').at(-1)).toMatchObject({
      q: 'First row',
      tab: 'unread',
      workspaceId: WORKSPACE_A,
    });
    expect(mockFake.callsOf('list').every((call) => call.q === undefined)).toBe(true);
    expect(screen.getByLabelText('Search conversations')).toHaveProp('value', 'Second row');
  });

  it('refreshes only page one of a longer list and keeps the loaded tail while the cursor boundary agrees', async () => {
    const paged = createFakeInbox({ pageSize: 1 });
    paged.setCapabilityPermissions(PERMISSIONS);
    mockFake = {
      ...paged,
      ...withChannelRoster(paged, { [WORKSPACE_A]: [buildRosterChannel(100)] }),
      holdList: paged.hold,
      failList: paged.failNext,
    };
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(1, {
        lastMessagePreview: 'First row',
        sortAt: '2026-12-30T11:00:00.000Z',
      }),
      messages: [buildMessage(1, uuid(1)), buildMessage(2, uuid(1))],
    });
    mockFake.addConversation(WORKSPACE_A, {
      item: buildConversation(2, {
        lastMessagePreview: 'Second row',
        sortAt: '2026-12-30T10:00:00.000Z',
      }),
    });
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Second row');
    const base = mockFake.callsOf('list').length;
    await advance(20_000);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(base + 1));
    expect(mockFake.callsOf('list').at(-1)?.cursor).toBeUndefined();
    await screen.findByText('Second row');
  });

  it('closes the new mount when a 403 held across a readiness blink lands late, and never reopens it', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    const release = mockFake.holdList('list');
    await advance(20_000);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    mockSelectionReady = false;
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    mockSelectionReady = true;
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    // The new mount reads its own fresh rows first; only the held old read then answers 403.
    await screen.findByText('First row');
    mockFake.failList('list', 1, 403, 'forbidden');
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await screen.findByTestId('inbox-access-changed');
    const denied = reads();
    await advance(120_000);
    expect(reads()).toEqual(denied);
  });

  it('does not let a late 401 from the previous session close the new session mount', async () => {
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('First row');
    const release = mockFake.holdList('list');
    await advance(20_000);
    await waitFor(() => expect(mockFake.callsOf('list')).toHaveLength(2));
    mockSessionId = 'session-2';
    await act(async () => {
      commitSelection(WORKSPACE_A);
    });
    await screen.rerender(
      <Wrapper>
        <InboxHome />
      </Wrapper>
    );
    await screen.findByText('First row');
    mockFake.failList('list', 1, 401, 'unauthorized');
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(screen.queryByTestId('inbox-access-changed')).toBeNull();
    expect(screen.getByText('First row')).toBeOnTheScreen();
    const base = reads().list;
    await advance(20_000);
    expect(reads().list).toBe(base + 1);
  });

  it('keeps a repeated server cursor ended while only page one is polled', async () => {
    const paged = createFakeInbox({ pageSize: 1 });
    paged.setCapabilityPermissions(PERMISSIONS);
    mockFake = {
      ...paged,
      ...withChannelRoster(paged, { [WORKSPACE_A]: [buildRosterChannel(100)] }),
      holdList: paged.hold,
      failList: paged.failNext,
    };
    for (let n = 1; n <= 3; n += 1)
      mockFake.addConversation(WORKSPACE_A, {
        item: buildConversation(n, {
          lastMessagePreview: `Row ${n}`,
          sortAt: new Date(Date.UTC(2026, 0, n, 10)).toISOString(),
        }),
      });
    paged.forceCursor('list', '1');
    commitSelection(WORKSPACE_A);
    await mountInbox();
    await screen.findByText('Row 3');
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByText('Row 2');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
    expect(mockFake.callsOf('list')[1]).toMatchObject({ cursor: '1' });
    const loaded = mockFake.callsOf('list').length;
    await advance(60_000);
    const polled = mockFake.callsOf('list').slice(loaded);
    expect(polled.length).toBeGreaterThanOrEqual(3);
    expect(polled.every((call) => call.cursor === undefined)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.queryByText(/Showing the most recent/)).toBeNull();
  });

  describe('with the reply permission', () => {
    const REPLY = ['inbox.read', 'inbox.reply'];
    beforeEach(() => {
      mockWorkspace = { id: WORKSPACE_A, timezone: 'Asia/Kolkata', permissions: REPLY };
      mockFake.setCapabilityPermissions(REPLY);
      commitSelection(WORKSPACE_A, REPLY);
    });

    it('marks a fresh active unread thread read once and refreshes the surfaces once after it', async () => {
      await mountInbox();
      await screen.findByText('First row');
      await advance(1);
      const beforeOpen = reads();
      await fireEvent.press(screen.getByRole('button', { name: /First row/ }));
      await screen.findByText('Message 2');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_000);
      });
      expect(mockFake.callsOf('read')).toHaveLength(1);
      expect(reads().list).toBe(beforeOpen.list + 1);
      expect(reads().detail).toBe(beforeOpen.detail + 2);
      expect(reads().timeline).toBe(beforeOpen.timeline + 2);
      await advance(5_000);
      expect(mockFake.callsOf('read')).toHaveLength(1);
    });

    it('never marks read while hidden and marks once when it is visible again', async () => {
      await mountInbox();
      await screen.findByText('First row');
      const releaseDetail = mockFake.holdList('detail');
      await fireEvent.press(screen.getByRole('button', { name: /First row/ }));
      await act(async () => {
        mockVisible.set(false);
        await jest.advanceTimersByTimeAsync(1);
      });
      await act(async () => {
        releaseDetail();
        await jest.advanceTimersByTimeAsync(60_000);
      });
      expect(mockFake.callsOf('read')).toHaveLength(0);
      await act(async () => {
        mockVisible.set(true);
        await jest.advanceTimersByTimeAsync(1_000);
      });
      await screen.findByText('Message 2');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_000);
      });
      expect(mockFake.callsOf('read')).toHaveLength(1);
    });
  });

  it('stops all refresh work after the Inbox unmounts', async () => {
    commitSelection(WORKSPACE_A);
    const view = await mountInbox();
    await screen.findByText('First row');
    await view.unmount();
    const base = reads();
    await advance(120_000);
    expect(reads()).toEqual(base);
  });
});
