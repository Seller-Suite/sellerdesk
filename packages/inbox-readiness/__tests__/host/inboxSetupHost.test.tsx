import { createApiClient, getReceiptHealth } from '@repo/api-client';
import type { Permission, WorkspaceWriteCapabilities } from '@repo/contracts';
import { useIsWideLayout } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { PROVIDER_VERIFICATION_NOTES, READINESS_STRINGS } from '../../src/constants';
import { InboxSetupHost } from '../../src/host/inboxSetupHost';
import type {
  InboxSetupHostProps,
  ReadinessSessionState,
  ReadinessActorBinding,
  ReadinessActorSnapshotReader,
  ReadinessWorkspaceSelection,
} from '../../src/host/types';
import { isReadinessSessionCoherent } from '../../src/host/utils';
import {
  OTHER_WORKSPACE_ID,
  USER_ID,
  WORKSPACE_ID,
  buildChecks,
  buildHealth,
  buildUnhealthy,
} from '../utils/healthFixtures';

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return { ...actual, useIsWideLayout: jest.fn(() => false) };
});
jest.mocked(useIsWideLayout).mockReturnValue(false);

const ADMIN_PERMISSIONS: Permission[] = ['channels.manage', 'inbox.read'];
const SETTLED = { session: settledSession(), selection: selecting() };

/** A settled session for the signed-in user, as the auth hook reports it. */
function settledSession(userId = USER_ID, sessionId = 'session-1'): ReadinessSessionState {
  return { isPending: false, data: { user: { id: userId }, session: { id: sessionId, userId } } };
}

/** The workspace context's value for a settled selection of one workspace. */
function selecting(
  id = WORKSPACE_ID,
  permissions: Permission[] = ADMIN_PERMISSIONS,
  isSelectionReady = true
): ReadinessWorkspaceSelection {
  return { selectedWorkspace: { id, role: 'admin', permissions }, isSelectionReady };
}

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
/** The workspace a request names in its path. */
const workspaceOf = (url: URL) => url.pathname.split('/')[3] ?? '';

/** What the fake API serves for the next read; tests replace it to hold or refuse a read. */
let serve: (url: URL, init?: RequestInit) => Promise<Response>;
const setupCalls = () =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/inbox/setup'));

/** A promise a test settles by hand, to hold a read in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** The data every cached query still holds; a closed visit must hold none. */
function retainedData(client: QueryClient) {
  return client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.data !== undefined);
}

type Props = Partial<InboxSetupHostProps>;

/** Mounts the host in a query client the test can inspect, with props it can change later. */
async function mount(initial: Props = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const transport = createApiClient('http://api.test', { fetch: fetchMock });
  const defaults: InboxSetupHostProps = {
    session: settledSession(),
    selection: selecting(),
    client: transport,
    isOnline: true,
    connectionEpoch: 0,
    reader: null,
    isOnlineNow: () => true,
    memberAuthority: { capability: null, isCurrent: () => false },
  };
  // Each rerender changes only the props it names; the rest stay as they were.
  let current: Props = initial;
  const proofs = new Map<string, WorkspaceWriteCapabilities>();
  let liveProof: WorkspaceWriteCapabilities | null = null;
  let fixtureActor: ReadinessActorBinding | null = null;
  const readers = new Map<InboxSetupHostProps['client'], ReadinessActorSnapshotReader>();
  const isCurrent = (proof: WorkspaceWriteCapabilities | null) =>
    proof !== null && proof === liveProof;
  const isOnlineNow = (epoch: number) =>
    current.isOnline !== false && epoch === (current.connectionEpoch ?? 0);
  const tree = (props: Props) => {
    const selected = (props.selection ?? defaults.selection).selectedWorkspace;
    const key = selected ? JSON.stringify([selected.id, [...selected.permissions].sort()]) : '';
    if (selected && !proofs.has(key)) {
      proofs.set(key, {
        workspaceId: selected.id,
        memberId: '11111111-1111-4111-8111-111111111111',
        permissions: [...selected.permissions],
        currency: null,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    }
    liveProof = proofs.get(key) ?? null;
    const session = (props.session ?? defaults.session).data;
    fixtureActor =
      session?.session && selected && liveProof
        ? {
            userId: session.user.id,
            sessionId: session.session.id,
            memberId: liveProof.memberId,
            workspaceId: selected.id,
          }
        : null;
    const client = props.client ?? transport;
    if (!readers.has(client)) {
      // Synthetic server actor fixture only. The real workspace-only GET does not attest this binding.
      readers.set(client, {
        client,
        read: async (expected, signal) => {
          const actor = fixtureActor;
          if (!actor) throw new Error('missing synthetic actor');
          const health = await getReceiptHealth(
            client,
            { workspaceId: expected.workspaceId },
            { signal }
          );
          return { actor, health };
        },
      });
    }
    return (
      <QueryClientProvider client={queryClient}>
        <InboxSetupHost
          {...defaults}
          memberAuthority={{ capability: liveProof, isCurrent }}
          isOnlineNow={isOnlineNow}
          reader={readers.get(client) ?? null}
          {...props}
        />
      </QueryClientProvider>
    );
  };
  const view = await render(tree(current));
  return {
    queryClient,
    transport,
    rerender: (props: Props) => {
      current = { ...current, ...props };
      return view.rerender(tree(current));
    },
    unmount: () => view.unmount(),
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  serve = async (url) => Response.json(buildHealth({ workspaceId: workspaceOf(url) }));
  fetchMock.mockImplementation(async (input, init) => serve(new URL(String(input)), init));
});

describe('InboxSetupHost', () => {
  it('reads one setup snapshot for the signed-in admin and says only what was checked', async () => {
    await mount();
    expect(await screen.findByText('Local checks passed')).toBeTruthy();
    expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(
      PROVIDER_VERIFICATION_NOTES.unverified
    );
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
    const [url, init] = setupCalls()[0]!;
    expect(new URL(String(url)).pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/inbox/setup`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the session is still loading', { session: { isPending: true } }],
    ['the session is refreshing', { session: { ...settledSession(), isRefetching: true } }],
    ['the session failed', { session: { ...settledSession(), error: new Error('x') } }],
    [
      'the session belongs to another user',
      {
        session: {
          isPending: false,
          data: { user: { id: USER_ID }, session: { id: 's', userId: 'someone-else' } },
        },
      },
    ],
    [
      'the selection has not settled',
      { selection: selecting(WORKSPACE_ID, ADMIN_PERMISSIONS, false) },
    ],
  ] as [string, Props][])(
    'reads nothing while %s, then reads once it settles',
    async (_label, held) => {
      const view = await mount(held);
      expect(screen.getByTestId('readiness-loading')).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
      await view.rerender(SETTLED);
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('shows loading and reads nothing without a user, a session or a selected workspace', async () => {
    const view = await mount({ session: { isPending: false, data: null } });
    expect(screen.getByTestId('inbox-readiness-host-loading')).toBeTruthy();
    await view.rerender({ selection: { selectedWorkspace: undefined, isSelectionReady: true } });
    expect(screen.getByTestId('inbox-readiness-host-loading')).toBeTruthy();
    await view.rerender({
      session: { isPending: false, data: { user: { id: USER_ID }, session: null } },
    });
    expect(screen.getByTestId('inbox-readiness-host-loading')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks nothing of a member without the permission and shows the access message', async () => {
    await mount({ selection: selecting(WORKSPACE_ID, ['inbox.read']) });
    expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never shows a body for another workspace and does not claim lost access', async () => {
    const onAccessLost = jest.fn();
    serve = async () => Response.json(buildHealth({ workspaceId: OTHER_WORKSPACE_ID }));
    await mount({ onAccessLost });
    expect(await screen.findByText(READINESS_STRINGS.mismatchBody)).toBeTruthy();
    expect(screen.queryByText('Local checks passed')).toBeNull();
    expect(onAccessLost).not.toHaveBeenCalled();
  });

  it('refuses a forged ready verdict whose Meta checks were never run', async () => {
    const forged = { ...buildHealth(), overall: 'ready', providerVerification: 'verified' };
    serve = async () => Response.json(forged);
    await mount();
    expect(await screen.findByText(READINESS_STRINGS.unknownBody)).toBeTruthy();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
  });

  it('keeps the attention verdict and unverified Meta note for an unhealthy snapshot', async () => {
    serve = async () => Response.json(buildUnhealthy());
    await mount();
    expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(/Needs attention/);
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
  });

  it('shows a Meta side that was truly verified only when every check says so', async () => {
    serve = async () =>
      Response.json(
        buildHealth({
          overall: 'ready',
          providerVerification: 'verified',
          checks: buildChecks({ providerPermissions: 'ok', appReview: 'ok' }),
        })
      );
    await mount();
    expect(await screen.findByText('Ready to receive messages')).toBeTruthy();
  });

  describe('a new authorization identity starts a new visit', () => {
    it.each([
      ['user', { session: settledSession('user-2', 'session-1') }],
      ['session', { session: settledSession(USER_ID, 'session-2') }],
      ['workspace', { selection: selecting(OTHER_WORKSPACE_ID) }],
      ['permissions', { selection: selecting(WORKSPACE_ID, ['channels.manage']) }],
      ['client', { client: createApiClient('http://api.test', { fetch: fetchMock }) }],
    ] as [string, Props][])('after a change of %s', async (_label, change) => {
      const first = deferred<Response>();
      const answers = [first.promise];
      serve = async (url) =>
        answers.shift() ?? Response.json(buildHealth({ workspaceId: workspaceOf(url) }));
      const view = await mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await view.rerender(change);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      // The earlier visit's late answer, even a worse one, is never shown.
      await act(async () => {
        first.resolve(Response.json(buildUnhealthy()));
        await first.promise;
      });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(screen.queryByText(/Needs attention/)).toBeNull();
    });

    it('does not restart for an equal client, only for a replaced one', async () => {
      const view = await mount();
      await screen.findByText('Local checks passed');
      await view.rerender({ client: view.transport });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('readiness lost in flight', () => {
    it('retires a running read when the selection stops being settled and recovers without showing it', async () => {
      const stale = deferred<Response>();
      const signals: (AbortSignal | undefined | null)[] = [];
      const answers = [stale.promise];
      serve = async (_url, init) => {
        signals.push(init?.signal);
        return answers.shift() ?? Response.json(buildHealth());
      };
      const view = await mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await view.rerender({ selection: selecting(WORKSPACE_ID, ADMIN_PERMISSIONS, false) });
      expect(screen.getByTestId('readiness-loading')).toBeTruthy();
      expect(signals[0]?.aborted).toBe(true);
      expect(retainedData(view.queryClient)).toHaveLength(0);
      await view.rerender(SETTLED);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await act(async () => {
        stale.resolve(Response.json(buildUnhealthy()));
        await stale.promise;
      });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(screen.queryByText(/Needs attention/)).toBeNull();
    });

    it('purges a loaded snapshot while the session refreshes and shows none until the new read', async () => {
      const recovery = deferred<Response>();
      serve = async () => Response.json(buildUnhealthy());
      const view = await mount();
      expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(/Needs attention/);
      await view.rerender({ session: { ...settledSession(), isRefetching: true } });
      expect(screen.queryByText(/Needs attention/)).toBeNull();
      expect(retainedData(view.queryClient)).toHaveLength(0);
      serve = async () => recovery.promise;
      await view.rerender(SETTLED);
      expect(screen.queryByText(/Needs attention/)).toBeNull();
      expect(screen.getByTestId('readiness-loading')).toBeTruthy();
      await act(async () => {
        recovery.resolve(Response.json(buildHealth()));
        await recovery.promise;
      });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
    });

    it('clears everything when the user signs out', async () => {
      const view = await mount();
      await screen.findByText('Local checks passed');
      await view.rerender({ session: { isPending: false, data: null } });
      expect(screen.getByTestId('inbox-readiness-host-loading')).toBeTruthy();
      expect(retainedData(view.queryClient)).toHaveLength(0);
    });
  });

  describe('online freshness', () => {
    it('hides and discards a loaded snapshot while offline, and reads afresh once back online', async () => {
      const recovery = deferred<Response>();
      serve = async () => Response.json(buildUnhealthy());
      const view = await mount();
      expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(/Needs attention/);
      await view.rerender({ isOnline: false });
      expect(screen.queryByText(/Needs attention/)).toBeNull();
      expect(screen.queryByText(READINESS_STRINGS.refreshLabel)).toBeNull();
      expect(screen.getByTestId('readiness-offline')).toBeTruthy();
      expect(retainedData(view.queryClient)).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      serve = async () => recovery.promise;
      await view.rerender({ isOnline: true });
      expect(screen.queryByText(/Needs attention/)).toBeNull();
      expect(screen.getByTestId('readiness-loading')).toBeTruthy();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await act(async () => {
        recovery.resolve(Response.json(buildHealth()));
        await recovery.promise;
      });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(screen.queryByTestId('readiness-offline')).toBeNull();
    });

    it('reads nothing while offline from the start, then reads once when online', async () => {
      const view = await mount({ isOnline: false });
      expect(screen.getByTestId('readiness-offline')).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
      await view.rerender({ isOnline: true });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('hides a failure and its retry while offline, so an old error does not look current either', async () => {
      serve = async () => {
        throw new TypeError('network down');
      };
      const view = await mount();
      expect(await screen.findByText(READINESS_STRINGS.networkBody)).toBeTruthy();
      await view.rerender({ isOnline: false });
      expect(screen.queryByText(READINESS_STRINGS.networkBody)).toBeNull();
      expect(screen.queryByText(READINESS_STRINGS.retryLabel)).toBeNull();
      expect(screen.getByTestId('readiness-offline')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('drops a read in flight when the device goes offline and never shows its late result', async () => {
      const stale = deferred<Response>();
      serve = async () => stale.promise;
      const view = await mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await view.rerender({ isOnline: false });
      expect(setupCalls()[0]![1]?.signal?.aborted).toBe(true);
      serve = async () => new Promise<Response>(() => undefined);
      await view.rerender({ isOnline: true });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await act(async () => {
        stale.resolve(Response.json(buildUnhealthy()));
        await stale.promise;
      });
      expect(screen.queryByText(/Needs attention/)).toBeNull();
      expect(retainedData(view.queryClient)).toHaveLength(0);
    });

    it('still latches a late refusal of a read made before going offline, once, for the same sign-in', async () => {
      const onAccessLost = jest.fn();
      const late = deferred<Response>();
      const view = await mount({ onAccessLost });
      await screen.findByText('Local checks passed');
      serve = async () => late.promise;
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await view.rerender({ isOnline: false });
      await act(async () => {
        late.resolve(new Response(null, { status: 403 }));
        await late.promise;
      });
      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      await view.rerender({ isOnline: true });
      expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(screen.queryByText('Local checks passed')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(retainedData(view.queryClient)).toHaveLength(0);
    });
  });

  describe('refusals', () => {
    it('latches a refusal, tells the app once and reads nothing more', async () => {
      const onAccessLost = jest.fn();
      serve = async () => new Response(null, { status: 403 });
      const view = await mount({ onAccessLost });
      expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      await view.rerender({ selection: selecting(WORKSPACE_ID, ADMIN_PERMISSIONS, false) });
      await view.rerender(SETTLED);
      expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(retainedData(view.queryClient)).toHaveLength(0);
    });

    it('latches a late refusal of a refresh and removes the snapshot already shown', async () => {
      const onAccessLost = jest.fn();
      const view = await mount({ onAccessLost });
      await screen.findByText('Local checks passed');
      serve = async () => new Response(null, { status: 401 });
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      expect(screen.queryByText('Local checks passed')).toBeNull();
      expect(retainedData(view.queryClient)).toHaveLength(0);
    });

    it('does not tell the app about a refusal that lands after the screen closed', async () => {
      const onAccessLost = jest.fn();
      const late = deferred<Response>();
      serve = async () => late.promise;
      const view = await mount({ onAccessLost });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await view.unmount();
      await act(async () => {
        late.resolve(new Response(null, { status: 403 }));
        await late.promise;
      });
      expect(onAccessLost).not.toHaveBeenCalled();
    });
  });

  it('keeps nothing cached once the screen closes and only ever sends GETs to the setup path', async () => {
    const view = await mount();
    await screen.findByText('Local checks passed');
    fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      fetchMock.mock.calls.every(
        ([url, init]) =>
          init?.method === 'GET' &&
          new URL(String(url)).pathname === `/api/workspaces/${WORKSPACE_ID}/inbox/setup`
      )
    ).toBe(true);
    await view.unmount();
    expect(view.queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
});

describe('isReadinessSessionCoherent', () => {
  it('needs a settled session of the signed-in user', () => {
    expect(isReadinessSessionCoherent(settledSession())).toBe(true);
    expect(isReadinessSessionCoherent({ isPending: false })).toBe(false);
    expect(isReadinessSessionCoherent({ isPending: false, data: { user: { id: '' } } })).toBe(
      false
    );
  });
});
