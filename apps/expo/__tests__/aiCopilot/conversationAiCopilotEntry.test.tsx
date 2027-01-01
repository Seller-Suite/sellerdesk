import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { ConversationAiCopilotEntry } from '@/aiCopilot/conversationAiCopilotEntry';
import { AI_COPILOT_CONVERSATION_ENTRY_MOUNTED } from '@/aiCopilot/constants';
import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { inboxKeys } from '@/inbox/received/hooks';
import type { InboxScope } from '@/inbox/received/types';
import { createInboxVisit, InboxVisitProvider } from '@/inbox/received/visit';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { setAppState, uuid } from '../utils/fakeInboxServer';

const USER_ID = uuid(301);
const SESSION = 'synthetic-session-1';
const mockWorkspaceId = uuid(302);
const MEMBER_ID = uuid(303);
const CONVERSATION_ID = uuid(304);
const BASE = 'https://synthetic-ai.invalid';
const PERMISSIONS: Permission[] = ['inbox.read', 'inbox.reply', 'products.read'];
const REPLY = 'TEST-ONLY private draft';
const scopeBody = { workspaceId: mockWorkspaceId, conversationId: CONVERSATION_ID };
const mockPressHandlers = new Map<string, () => unknown>();
const mockSessionListeners = new Set<() => void>();
let mockSession = {
  data: {
    user: { id: USER_ID, emailVerified: true, role: 'user' },
    session: { id: SESSION, userId: USER_ID },
  },
  isPending: false,
  isRefetching: false,
  error: null,
};
const mockAtom = {
  get: () => mockSession,
  listen: (listener: () => void) => {
    mockSessionListeners.add(listener);
    return () => mockSessionListeners.delete(listener);
  },
};
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
let mockPermissions: Permission[];
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    get $store() {
      return { atoms: { session: mockAtom } };
    },
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: mockWorkspaceId, permissions: mockPermissions },
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockPressHandlers.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));

function proposal(text = REPLY) {
  return Response.json({
    userId: USER_ID,
    memberId: MEMBER_ID,
    draftOnly: true,
    generatedAt: '2026-12-30T10:00:00.000Z',
    proposal: { kind: 'suggest_reply', scope: scopeBody, text },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');
let queryClient: QueryClient;

beforeEach(() => {
  mockSession = {
    data: {
      user: { id: USER_ID, emailVerified: true, role: 'user' },
      session: { id: SESSION, userId: USER_ID },
    },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  mockSelection = createWorkspaceSelectionProof();
  mockPermissions = [...PERMISSIONS];
  mockPressHandlers.clear();
  mockSessionListeners.clear();
  setAppState('active');
  onlineManager.setOnline(true);
  const size = { width: 1280, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } },
  });
});
afterEach(async () => {
  await act(async () => queryClient.clear());
});
afterAll(() => {
  Dimensions.set({ window: originalWindow, screen: originalScreen });
});

async function setup({
  allowed = PERMISSIONS,
  member = MEMBER_ID,
  threadReady = true,
  settledTimeline = true,
  strict = false,
  proposalResponse = async () => proposal(),
}: {
  allowed?: Permission[];
  member?: string;
  threadReady?: boolean;
  settledTimeline?: boolean;
  strict?: boolean;
  proposalResponse?: () => Promise<Response>;
} = {}) {
  mockPermissions = [...allowed];
  const root = createRootSessionAuthority(mockAtom);
  const original = root.getSnapshot();
  const releaseRoot = root.subscribe(() => undefined);
  const getCookie = jest.fn(async () => 'TEST=actor');
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(BASE);
      expect(init?.cache).toBe('no-store');
      if (url.pathname === '/api/workspaces/' + mockWorkspaceId + '/write-capabilities') {
        return Response.json({
          workspaceId: mockWorkspaceId,
          memberId: member,
          currency: 'INR',
          permissions: mockPermissions,
          canCreateOrder: false,
          canCreateProduct: false,
          canAdjustStock: false,
        });
      }
      expect(url.pathname).toBe(
        '/api/workspaces/' +
          mockWorkspaceId +
          '/ai-copilot/conversations/' +
          CONVERSATION_ID +
          '/proposals/actor-bound'
      );
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        expectedMemberId: MEMBER_ID,
        expectedUserId: USER_ID,
      });
      return proposalResponse();
    }
  );
  const client = createApiClient(BASE, {
    fetch: transport,
    auth: { usesBrowserCookies: false, getCookie },
  });
  const fingerprint = [...mockPermissions].sort().join(',');
  mockSelection.commit(mockWorkspaceId, fingerprint, {
    userId: USER_ID,
    sessionId: SESSION,
    client,
  });
  const child = new AbortController();
  const visit = createInboxVisit();
  visit.activate();
  const scope: InboxScope = {
    userId: USER_ID,
    workspaceId: mockWorkspaceId,
    visitId: visit.id,
    timezone: 'Asia/Kolkata',
    canMarkRead: false,
    memberId: MEMBER_ID,
    permissionFingerprint: fingerprint,
    threadOpeningId: 'synthetic-exact-child-1',
    commandOpening: { signal: child.signal, isCurrent: () => !child.signal.aborted && threadReady },
  };
  queryClient.setQueryData(inboxKeys.conversation(scope, CONVERSATION_ID), { id: CONVERSATION_ID });
  if (settledTimeline)
    queryClient.setQueryData(inboxKeys.timeline(scope, CONVERSATION_ID), {
      pages: [],
      pageParams: [],
    });
  const copyText = jest.fn(async (_text: string) => undefined);
  const onThreadGone = jest.fn();
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={client}>
            <RootSessionDispatchProvider
              proof={original}
              isCurrent={(proof) => root.getSnapshot() === proof}
            >
              <InboxVisitProvider visit={visit}>{children}</InboxVisitProvider>
            </RootSessionDispatchProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    );
  }
  const entry = (
    <ConversationAiCopilotEntry
      scope={scope}
      conversationId={CONVERSATION_ID}
      isThreadCurrent={() => threadReady && !child.signal.aborted}
      onThreadGone={onThreadGone}
      copyText={copyText}
    />
  );
  const rendered = await render(strict ? <StrictMode>{entry}</StrictMode> : entry, {
    wrapper: Wrapper,
  });
  return {
    ...rendered,
    child,
    visit,
    scope,
    copyText,
    onThreadGone,
    transport,
    getCookie,
    releaseRoot,
  };
}

async function openAndDraft() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Assistant' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Draft with assistant' }));
}

it('keeps the production mount hard-off, and the staged host asks only after explicit draft choice', async () => {
  expect(AI_COPILOT_CONVERSATION_ENTRY_MOUNTED).toBe(false);
  const f = await setup();
  await screen.findByRole('button', { name: 'Assistant' });
  expect(f.transport).toHaveBeenCalledTimes(1); // fresh capability, nothing sent or drafted
  await fireEvent.press(screen.getByRole('button', { name: 'Assistant' }));
  expect(f.transport).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Draft with assistant' }));
  const text = await screen.findByLabelText('Suggested reply (you can edit it)');
  expect(text.props.value).toBe(REPLY);
  expect(f.transport).toHaveBeenCalledTimes(2);
  await fireEvent.changeText(text, 'TEST-ONLY edit');
  await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
  expect(f.copyText).toHaveBeenCalledWith('TEST-ONLY edit');
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
  expect(screen.queryByLabelText('Suggested reply (you can edit it)')).toBeNull();
  expect(f.transport).toHaveBeenCalledTimes(2);
  await f.unmount();
  f.releaseRoot();
});

it.each([
  { allowed: ['inbox.read', 'inbox.reply'] as Permission[] },
  { threadReady: false },
  { settledTimeline: false },
])(
  'does not render or even read capability before eligible exact thread authority: %j',
  async (options) => {
    const f = await setup(options);
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    expect(f.transport).not.toHaveBeenCalled();
    await f.unmount();
    f.releaseRoot();
  }
);

it('refuses a canonical member mismatch, never showing the assistant or accepting a draft', async () => {
  const f = await setup({ member: uuid(987) });
  await waitFor(() => expect(f.visit.isDenied()).toBe(true));
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  expect(f.transport).toHaveBeenCalledTimes(1);
  await f.unmount();
  f.releaseRoot();
});

it('vetoes a held native cookie when the child retires, before any proposal transport', async () => {
  const f = await setup();
  await screen.findByRole('button', { name: 'Assistant' });
  const held = deferred<string>();
  f.getCookie.mockImplementationOnce(() => held.promise);
  await openAndDraft();
  await waitFor(() => expect(f.getCookie).toHaveBeenCalledTimes(2));
  await act(async () => {
    f.child.abort();
    held.resolve('TEST=replacement');
  });
  expect(f.transport).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  await f.unmount();
  f.releaseRoot();
});

it('retains only the late refusal status in the original stable Inbox identity after retirement', async () => {
  const held = deferred<Response>();
  const f = await setup({ proposalResponse: () => held.promise });
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  await openAndDraft();
  await waitFor(() => expect(f.transport).toHaveBeenCalledTimes(2));
  await act(async () => f.child.abort());
  const other = createInboxVisit();
  other.activate();
  const response = Response.json(
    { error: { code: 'conversation_not_found', message: 'private' } },
    { status: 404 }
  );
  const json = jest.spyOn(response, 'json');
  await act(async () => held.resolve(response));
  await waitFor(() => expect(f.visit.isDenied()).toBe(true));
  expect(other.isOpen()).toBe(true);
  expect(f.onThreadGone).not.toHaveBeenCalled();
  expect(json).not.toHaveBeenCalled();
  expect(invalidate).not.toHaveBeenCalled();
  await f.unmount();
  f.releaseRoot();
});

it('closes an explicit current thread-not-found locally, not the whole identity', async () => {
  const f = await setup({
    proposalResponse: async () =>
      Response.json(
        { error: { code: 'conversation_not_found', message: 'gone' } },
        { status: 404 }
      ),
  });
  await openAndDraft();
  await waitFor(() => expect(f.onThreadGone).toHaveBeenCalledWith(CONVERSATION_ID));
  expect(f.visit.isDenied()).toBe(false);
  await f.unmount();
  f.releaseRoot();
});

it('retires cached draft and retained Copy on exact read generation replacement', async () => {
  const f = await setup();
  await openAndDraft();
  await screen.findByLabelText('Suggested reply (you can edit it)');
  const retained = mockPressHandlers.get('Copy reply')!;
  await act(async () => {
    // Even the same data shape with a new read count is a different authority receipt.
    queryClient.setQueryData(inboxKeys.conversation(f.scope, CONVERSATION_ID), {
      id: CONVERSATION_ID,
    });
  });
  expect(screen.queryByLabelText('Suggested reply (you can edit it)')).toBeNull();
  await act(async () => retained());
  expect(f.copyText).not.toHaveBeenCalled();
  await f.unmount();
  f.releaseRoot();
});

it('never dispatches a retained Draft callback after same-batch selection ABA', async () => {
  const f = await setup();
  await fireEvent.press(await screen.findByRole('button', { name: 'Assistant' }));
  const retained = mockPressHandlers.get('Draft with assistant')!;
  const old = mockSelection.proof.getSnapshot()!;
  await act(async () => {
    mockSelection.retire();
    mockSelection.commit(old.workspaceId, old.permissionFingerprint, old.authority);
    retained();
  });
  expect(f.transport).toHaveBeenCalledTimes(1);
  await f.unmount();
  f.releaseRoot();
});

it('retires a held credential on same-account root session ABA, even if the old child callback says current', async () => {
  const f = await setup();
  await screen.findByRole('button', { name: 'Assistant' });
  const held = deferred<string>();
  f.getCookie.mockImplementationOnce(() => held.promise);
  await openAndDraft();
  await waitFor(() => expect(f.getCookie).toHaveBeenCalledTimes(2));
  await act(async () => {
    const original = mockSession;
    mockSession = {
      ...original,
      data: { ...original.data, session: { id: 'synthetic-session-2', userId: USER_ID } },
    };
    mockSessionListeners.forEach((notify) => notify());
    mockSession = original;
    mockSessionListeners.forEach((notify) => notify());
    held.resolve('TEST=replacement');
  });
  expect(f.transport).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  await f.unmount();
  f.releaseRoot();
});

it('re-registers the staged child after genuine StrictMode effect replay without auto-drafting', async () => {
  const f = await setup({ strict: true });
  await screen.findByRole('button', { name: 'Assistant' });
  expect(f.transport.mock.calls.every(([url]) => String(url).endsWith('/write-capabilities'))).toBe(
    true
  );
  await openAndDraft();
  await screen.findByLabelText('Suggested reply (you can edit it)');
  expect(
    f.transport.mock.calls.filter(([url]) => String(url).endsWith('/proposals/actor-bound'))
  ).toHaveLength(1);
  await f.unmount();
  f.releaseRoot();
});

it('does not revive the old opening after an offline-online ABA', async () => {
  const f = await setup();
  await fireEvent.press(await screen.findByRole('button', { name: 'Assistant' }));
  const retained = mockPressHandlers.get('Draft with assistant')!;
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    retained();
  });
  expect(f.transport).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  await f.unmount();
  f.releaseRoot();
});

it('shows not configured without a retry or draft when the production agent is null', async () => {
  const f = await setup({
    proposalResponse: async () =>
      Response.json(
        { error: { code: 'service_unavailable', message: 'private detail' } },
        { status: 503 }
      ),
  });
  await openAndDraft();
  await screen.findByText(
    'The assistant is not set up for this workspace yet. Please reply manually.'
  );
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.queryByLabelText('Suggested reply (you can edit it)')).toBeNull();
  expect(f.transport).toHaveBeenCalledTimes(2);
  await f.unmount();
  f.releaseRoot();
});
