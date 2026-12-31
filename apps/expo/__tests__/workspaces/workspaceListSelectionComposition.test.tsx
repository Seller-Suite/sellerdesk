import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren, ReactElement } from 'react';
import { useEffect } from 'react';
import { Text } from 'react-native';

import type { RouteAccess } from '@/auth/types';
import type { WorkspaceContextValue } from '@/shell/types';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { WorkspaceStack } from '@/workspaces/workspaceStack';

// Shows the workspace context the selection exposes, from inside the real provider the stack mounts.
let mockLatestContext: WorkspaceContextValue | null = null;
function MockProbe(): ReactElement {
  const value = useWorkspaceContext();
  useEffect(() => {
    mockLatestContext = value;
  }, [value]);
  return (
    <Text testID="probe">
      {`ready:${value.isSelectionReady};selected:${value.selectedWorkspace?.id ?? 'none'};count:${value.workspaces.length}`}
    </Text>
  );
}

// A stand-in navigator that renders only the screens whose guard is open; the workspace group renders the probe.
jest.mock('expo-router', () => {
  const { Text: MockText } = jest.requireActual('react-native');
  function Stack({ children }: PropsWithChildren) {
    return <>{children}</>;
  }
  Stack.Protected = function Protected({ children, guard }: PropsWithChildren<{ guard: boolean }>) {
    return guard ? <>{children}</> : null;
  };
  Stack.Screen = function Screen({ name }: { name: string }) {
    return name === '(workspace)' ? <MockProbe /> : <MockText>{`screen:${name}`}</MockText>;
  };
  return { Stack };
});

// An in-memory selection store that records every read and write, so the tests can see exactly what reached storage.
const mockStore = new Map<string, string>();
const mockStorageCalls: { op: 'read' | 'write'; key: string; value?: string }[] = [];
let mockWriteDelay: (workspaceId: string) => Promise<void> = async () => undefined;
jest.mock('@/shell/workspaceSelectionStorage', () => ({
  workspaceSelectionStorage: {
    read: jest.fn(async (key: string) => {
      mockStorageCalls.push({ op: 'read', key });
      return mockStore.get(key) ?? null;
    }),
    write: jest.fn(async (key: string, value: string) => {
      await mockWriteDelay(value);
      mockStorageCalls.push({ op: 'write', key, value });
      mockStore.set(key, value);
    }),
  },
}));

const USER_A = 'a1111111-1111-4111-8111-111111111111';
const USER_B = 'b2222222-2222-4222-8222-222222222222';
// The legacy key format, kept as it was before the SellerSet rename: prefix, dot, then the encoded user id.
const KEY_A = 'sellerdesk.selectedWorkspace.v1.a1111111_2d_1111_2d_4111_2d_8111_2d_111111111111';
const KEY_B = 'sellerdesk.selectedWorkspace.v1.b2222222_2d_2222_2d_4222_2d_8222_2d_222222222222';
const SIGNED_IN: RouteAccess = { canUseWorkspace: true, canUseAdmin: false, canUseAuth: false };

const workspace = (id: string, name: string): WorkspaceListItem => ({
  id,
  name,
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
});
const ACME = workspace('3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60', 'Acme');
const BETA = workspace('9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', 'Beta');
const GAMMA = workspace('5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', 'Gamma');

const list = (items: WorkspaceListItem[]) => Response.json({ workspaces: items });
const refusal = () =>
  Response.json({ error: { code: 'unauthorized', message: 'Sign in.' } }, { status: 401 });

type Call = { signal?: AbortSignal | null; answer: (response: Response) => void };

/** A fetch whose every call parks until the test answers it, rejecting with an abort when the call's signal aborts (unless told to ignore it, like a transport that cannot be cancelled). */
function parkedFetch({ ignoreAbort = false }: { ignoreAbort?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchMock = jest.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({ signal: init?.signal, answer: resolve });
        if (!ignoreAbort) {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
        }
      })
  );
  return { fetchMock, calls };
}

type HarnessProps = {
  userId: string | undefined;
  sessionId: string | undefined;
  isSettled?: boolean;
  isSessionFailed?: boolean;
  onRetrySession?: () => void;
};

/** Mounts the real stack, host provider, list hook and selection hook over one query client and one api client. */
async function mount(initial: HarnessProps, { ignoreAbort = false } = {}) {
  const parked = parkedFetch({ ignoreAbort });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 60_000, staleTime: 60_000 } },
  });
  const client = createApiClient('http://api.test', { fetch: parked.fetchMock });
  const Harness = (props: HarnessProps) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>
        <WorkspaceSelectionHostProvider
          client={client}
          isSettled={props.isSettled ?? true}
          sessionId={props.sessionId}
        >
          <WorkspaceStack
            access={props.userId ? SIGNED_IN : { ...SIGNED_IN, canUseWorkspace: false }}
            isSessionFailed={props.isSessionFailed}
            onRetrySession={props.onRetrySession}
            userId={props.userId}
          />
        </WorkspaceSelectionHostProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  const view = await render(<Harness {...initial} />);
  const update = (next: HarnessProps) => view.rerender(<Harness {...next} />);
  return { ...parked, queryClient, update };
}

const probeText = () => screen.getByTestId('probe').props.children as string;
const writesTo = (key: string) =>
  mockStorageCalls.filter((call) => call.op === 'write' && call.key === key);

describe('workspace list and selection, composed and mounted', () => {
  beforeEach(() => {
    mockStore.clear();
    mockStorageCalls.length = 0;
    mockLatestContext = null;
    mockWriteDelay = async () => undefined;
  });

  it('selects the workspace saved under the legacy key once the settled session has answered', async () => {
    mockStore.set(KEY_A, BETA.id);
    const { calls, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));

    await act(async () => calls[0]?.answer(list([ACME, BETA])));

    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${BETA.id};count:2`));
    expect(mockStorageCalls.filter((call) => call.op === 'read').map((call) => call.key)).toEqual([
      KEY_A,
    ]);
    expect(queryClient.getQueryData(['workspaces', USER_A])).toEqual([ACME, BETA]);
    await act(async () => queryClient.clear());
  });

  it('retires list, selection and dispatch while the same session refreshes, then restores them without reloading storage', async () => {
    mockStore.set(KEY_A, ACME.id);
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME, BETA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:2`));
    // A query of the selected business, cached while it is selected.
    queryClient.setQueryData(['orders', 'list', ACME.id], { rows: 1 });

    await update({ userId: USER_A, sessionId: 'session-1', isSettled: false });

    // Nothing is exposed, nothing is cached for the list, and a choice made now never reaches storage.
    expect(probeText()).toBe('ready:false;selected:none;count:0');
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    await act(async () => mockLatestContext?.selectWorkspace(BETA.id));
    expect(writesTo(KEY_A)).toHaveLength(0);
    // The routes stay where the last settled answer put them, and no loader is laid over them, so no screen is unmounted.
    expect(screen.getByTestId('probe')).toBeOnTheScreen();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();

    await update({ userId: USER_A, sessionId: 'session-1', isSettled: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]?.answer(list([ACME, BETA])));

    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:2`));
    expect(mockStorageCalls.filter((call) => call.op === 'read')).toHaveLength(1);
    expect(writesTo(KEY_A)).toHaveLength(0);
    await act(async () => queryClient.clear());
  });

  it('resolves the selection from the fresh list after the same session recovers, never from the list cached before', async () => {
    mockStore.set(KEY_A, ACME.id);
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME, BETA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:2`));

    await update({ userId: USER_A, sessionId: 'session-1', isSettled: false });
    await update({ userId: USER_A, sessionId: 'session-1', isSettled: true });
    await waitFor(() => expect(calls).toHaveLength(2));

    // The recovered session is ready, but its list has not been read: no business is exposed from the old membership.
    await waitFor(() => expect(probeText()).toBe('ready:true;selected:none;count:0'));
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();

    // The seller was removed from Acme meanwhile; only the fresh list decides, and the saved choice is left alone.
    await act(async () => calls[1]?.answer(list([BETA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${BETA.id};count:1`));
    expect(writesTo(KEY_A)).toHaveLength(0);
    await act(async () => queryClient.clear());
  });

  it('keeps a 401 that answers late for the same sign-in latched through a readiness change, with one retry offered', async () => {
    const { calls, update, queryClient } = await mount(
      { userId: USER_A, sessionId: 'session-1' },
      { ignoreAbort: true }
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await update({ userId: USER_A, sessionId: 'session-1', isSettled: false });
    await update({ userId: USER_A, sessionId: 'session-1', isSettled: true });
    await waitFor(() => expect(calls).toHaveLength(2));

    await act(async () => calls[0]?.answer(refusal()));
    await waitFor(() => expect(screen.getByTestId('workspace-check-failed')).toBeOnTheScreen());

    // The other read's list is not shown, and further readiness changes neither lift the refusal nor read again.
    await act(async () => calls[1]?.answer(list([ACME])));
    await update({ userId: USER_A, sessionId: 'session-1', isSettled: false });
    await update({ userId: USER_A, sessionId: 'session-1', isSettled: true });
    expect(screen.getByTestId('workspace-check-failed')).toBeOnTheScreen();
    expect(screen.queryByTestId('probe')).toBeNull();
    expect(calls).toHaveLength(2);
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    await act(async () => queryClient.clear());
  });

  it('keeps a denial that answers while the user snapshot is missing, through to the same user coming back, with no private data in between', async () => {
    mockStore.set(KEY_A, ACME.id);
    const { calls, update, queryClient } = await mount(
      { userId: USER_A, sessionId: 'session-1' },
      { ignoreAbort: true }
    );
    await waitFor(() => expect(calls).toHaveLength(1));

    await update({ userId: undefined, sessionId: undefined, isSettled: false });
    await act(async () => calls[0]?.answer(refusal()));
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    expect(screen.queryByTestId('probe')).toBeNull();

    await update({ userId: USER_A, sessionId: 'session-1', isSettled: true });

    await waitFor(() => expect(screen.getByTestId('workspace-check-failed')).toBeOnTheScreen());
    expect(calls).toHaveLength(1);
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    expect(writesTo(KEY_A)).toHaveLength(0);
    await act(async () => queryClient.clear());
  });

  it('lets a genuinely different user take over after the missing-snapshot gap, unaffected by the first user’s late denial', async () => {
    mockStore.set(KEY_B, GAMMA.id);
    const { calls, update, queryClient } = await mount(
      { userId: USER_A, sessionId: 'session-1' },
      { ignoreAbort: true }
    );
    await waitFor(() => expect(calls).toHaveLength(1));

    await update({ userId: undefined, sessionId: undefined, isSettled: false });
    await update({ userId: USER_B, sessionId: 'session-b', isSettled: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[0]?.answer(refusal()));
    await act(async () => calls[1]?.answer(list([GAMMA])));

    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${GAMMA.id};count:1`));
    expect(screen.queryByTestId('workspace-check-failed')).toBeNull();
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    await act(async () => queryClient.clear());
  });

  it('aborts the read and retires the selection when the same user’s session is replaced mid-read, leaving the stored key alone', async () => {
    mockStore.set(KEY_A, ACME.id);
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));

    await update({ userId: USER_A, sessionId: 'session-2' });
    await waitFor(() => expect(calls).toHaveLength(2));
    // The retired read is aborted, and answering it late changes nothing.
    expect(calls[0]?.signal?.aborted).toBe(true);
    await act(async () => calls[0]?.answer(list([GAMMA])));
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();

    await act(async () => calls[1]?.answer(list([ACME, BETA])));

    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:2`));
    expect(mockStore.get(KEY_A)).toBe(ACME.id);
    expect(writesTo(KEY_A)).toHaveLength(0);
    await act(async () => queryClient.clear());
  });

  it('shows nothing of the previous user when another user takes over, and reads that user’s own key', async () => {
    mockStore.set(KEY_A, ACME.id);
    mockStore.set(KEY_B, GAMMA.id);
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-a' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`));

    await update({ userId: USER_B, sessionId: 'session-b' });

    expect(probeText()).not.toContain(ACME.id);
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]?.answer(list([GAMMA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${GAMMA.id};count:1`));
    expect(mockStorageCalls.filter((call) => call.op === 'read').map((call) => call.key)).toEqual([
      KEY_A,
      KEY_B,
    ]);
    await act(async () => queryClient.clear());
  });

  it('latches a late 401 for the same session: no list, no selection, no other business cached, storage kept, retry offered', async () => {
    mockStore.set(KEY_A, ACME.id);
    // A transport that cannot be cancelled, so a superseded read can still answer late.
    const { calls, queryClient } = await mount(
      { userId: USER_A, sessionId: 'session-1' },
      { ignoreAbort: true }
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`));
    queryClient.setQueryData(['orders', 'list', ACME.id], { rows: 1 });
    // A refresh starts, and a newer refresh of the same sign-in supersedes it and answers first.
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: ['workspaces', USER_A] });
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: ['workspaces', USER_A] });
    });
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => calls[2]?.answer(list([ACME])));
    expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`);

    // The superseded read now comes back refused, under the same session.
    await act(async () => calls[1]?.answer(refusal()));

    await waitFor(() => expect(screen.getByTestId('workspace-check-failed')).toBeOnTheScreen());
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    expect(queryClient.getQueryData(['orders', 'list', ACME.id])).toBeUndefined();
    expect(screen.queryByTestId('probe')).toBeNull();
    expect(mockStore.get(KEY_A)).toBe(ACME.id);
    expect(writesTo(KEY_A)).toHaveLength(0);

    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(4));
    await act(async () => calls.at(-1)?.answer(list([ACME])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`));
    await act(async () => queryClient.clear());
  });

  it('saves choices in order so the last one wins, even when an earlier save is slower', async () => {
    const { calls, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME, BETA, GAMMA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:3`));
    mockWriteDelay = async (workspaceId) => {
      if (workspaceId === BETA.id) await new Promise((resolve) => setTimeout(resolve, 60));
    };

    await act(async () => {
      mockLatestContext?.selectWorkspace(BETA.id);
      mockLatestContext?.selectWorkspace(GAMMA.id);
    });

    await waitFor(() => expect(mockStore.get(KEY_A)).toBe(GAMMA.id));
    expect(writesTo(KEY_A).map((call) => call.value)).toEqual([BETA.id, GAMMA.id]);
    expect(probeText()).toBe(`ready:true;selected:${GAMMA.id};count:3`);
    await act(async () => queryClient.clear());
  });

  it('stops showing a business the user is no longer an active member of, and drops its cached data', async () => {
    mockStore.set(KEY_A, BETA.id);
    const { calls, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME, BETA])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${BETA.id};count:2`));
    queryClient.setQueryData(['orders', 'list', BETA.id], { rows: 1 });

    await act(async () => {
      void queryClient.refetchQueries({ queryKey: ['workspaces', USER_A] });
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]?.answer(list([ACME])));

    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`));
    expect(queryClient.getQueryData(['orders', 'list', BETA.id])).toBeUndefined();
    await act(async () => queryClient.clear());
  });

  it('offers a session retry, not an endless cover, when the session itself failed, and keeps the screens mounted', async () => {
    const onRetrySession = jest.fn();
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([ACME])));
    await waitFor(() => expect(probeText()).toBe(`ready:true;selected:${ACME.id};count:1`));

    await update({
      userId: USER_A,
      sessionId: 'session-1',
      isSettled: false,
      isSessionFailed: true,
      onRetrySession,
    });

    expect(screen.getByTestId('workspace-check-failed')).toBeOnTheScreen();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();
    expect(screen.getByTestId('probe')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetrySession).toHaveBeenCalledTimes(1);
    await act(async () => queryClient.clear());
  });

  it('keeps business setup mounted for a seller without a workspace while the session refreshes', async () => {
    const { calls, update, queryClient } = await mount({ userId: USER_A, sessionId: 'session-1' });
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0]?.answer(list([])));
    expect(await screen.findByText('screen:workspace/create')).toBeOnTheScreen();

    await update({ userId: USER_A, sessionId: 'session-1', isSettled: false });

    expect(screen.getByText('screen:workspace/create')).toBeOnTheScreen();
    expect(screen.queryByTestId('workspace-check-loading')).toBeNull();
    expect(screen.queryByTestId('probe')).toBeNull();
    await act(async () => queryClient.clear());
  });
});
