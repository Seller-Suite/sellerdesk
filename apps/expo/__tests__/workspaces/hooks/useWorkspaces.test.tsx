import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { useWorkspaces } from '@/workspaces/hooks/useWorkspaces';

const USER_A = 'a1111111-1111-4111-8111-111111111111';
const USER_B = 'b2222222-2222-4222-8222-222222222222';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const OTHER_WORKSPACE = { ...WORKSPACE, id: '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', name: 'Beta' };

const REFUSAL = () =>
  Response.json({ error: { code: 'unauthorized', message: 'Sign in.' } }, { status: 401 });
const FAILURE = () =>
  Response.json({ error: { code: 'internal_error', message: 'Failed' } }, { status: 500 });

type HookProps = { enabled: boolean; userId?: string };
type FetchMock = jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

/** Builds a fetch whose answers are queued in order, each one a ready response. */
function queuedFetch(...responses: (() => Response)[]): FetchMock {
  const queue = [...responses];
  return jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    const next = queue.shift();
    if (!next) throw new Error('No response queued.');
    return next();
  });
}

/** Builds a fetch that parks every call until the test settles it, rejecting with an abort when the call's signal aborts. */
function parkedFetch({ ignoreAbort = false }: { ignoreAbort?: boolean } = {}) {
  const calls: { signal?: AbortSignal | null; resolve: (response: Response) => void }[] = [];
  const fetchMock: FetchMock = jest.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({ signal: init?.signal, resolve });
        // A transport that ignores the abort answers late, as a slow or misbehaving one can.
        if (!ignoreAbort) {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
        }
      })
  );
  return { fetchMock, calls };
}

/** Renders the hook over the given fetch; props can be changed with rerender. */
async function setup(
  fetchMock: FetchMock,
  initialProps: HookProps = { enabled: true, userId: USER_A }
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 } },
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook((props: HookProps) => useWorkspaces(props), {
    wrapper,
    initialProps,
  });
  return { ...rendered, fetchMock, queryClient };
}

describe('useWorkspaces', () => {
  it('loads the signed-in user’s workspaces under the per-user key', async () => {
    const { result, queryClient } = await setup(
      queuedFetch(() => Response.json({ workspaces: [WORKSPACE] }))
    );

    await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
    expect(queryClient.getQueryData(['workspaces', USER_A])).toEqual([WORKSPACE]);
    await act(async () => queryClient.clear());
  });

  it('does not call the API while disabled', async () => {
    const fetchMock = queuedFetch(() => Response.json({ workspaces: [] }));
    const { result, queryClient } = await setup(fetchMock, { enabled: false, userId: USER_A });

    expect(result.current.isPending).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => queryClient.clear());
  });

  it('never reads under the shared anonymous key when no user is known', async () => {
    const fetchMock = queuedFetch(() => Response.json({ workspaces: [WORKSPACE] }));
    const { result, queryClient } = await setup(fetchMock, { enabled: true });

    expect(result.current.isPending).toBe(true);
    expect(result.current.data).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    // The disabled observer may leave an idle entry, but it never holds data or a fetch.
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .every(({ state }) => state.data === undefined && state.fetchStatus === 'idle')
    ).toBe(true);
    await act(async () => queryClient.clear());
  });

  it('shows nothing cached while it is inactive', async () => {
    const fetchMock = queuedFetch(() => Response.json({ workspaces: [WORKSPACE] }));
    const { result, rerender, queryClient } = await setup(fetchMock);
    await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));

    await rerender({ enabled: false, userId: USER_A });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(true);
    await act(async () => queryClient.clear());
  });

  it('surfaces a failed load as an error instead of an empty list', async () => {
    const { result, queryClient } = await setup(queuedFetch(FAILURE));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    await act(async () => queryClient.clear());
  });

  it('keeps the last list when a later refresh fails for a reason that may pass', async () => {
    const { result, queryClient } = await setup(
      queuedFetch(() => Response.json({ workspaces: [WORKSPACE] }), FAILURE)
    );
    await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));

    await act(async () => {
      await result.current.refetch();
    });

    // The observer tells React through a scheduled batch, so the error may land a tick after the refetch settles.
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toEqual([WORKSPACE]);
    await act(async () => queryClient.clear());
  });

  it('retires a read when the user changes, so the late answer is never shown or cached', async () => {
    const { fetchMock, calls } = parkedFetch();
    const { result, rerender, queryClient } = await setup(fetchMock);
    await waitFor(() => expect(calls).toHaveLength(1));

    await rerender({ enabled: true, userId: USER_B });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]?.signal?.aborted).toBe(true);

    // The retired read answers late with the first user's list; the second user's read answers with theirs.
    await act(async () => {
      calls[0]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
      calls[1]?.resolve(Response.json({ workspaces: [OTHER_WORKSPACE] }));
    });

    await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    expect(queryClient.getQueryData(['workspaces', USER_B])).toEqual([OTHER_WORKSPACE]);
    await act(async () => queryClient.clear());
  });

  it('aborts a read begun under a replaced client, reads again with the new one, and never shows the old answer', async () => {
    const parked = parkedFetch();
    const replacement = queuedFetch(() => Response.json({ workspaces: [OTHER_WORKSPACE] }));
    const holder = { client: createApiClient('http://api.test', { fetch: parked.fetchMock }) };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 } },
    });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={holder.client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
    const { result, rerender } = await renderHook((props: HookProps) => useWorkspaces(props), {
      wrapper,
      initialProps: { enabled: true, userId: USER_A },
    });
    await waitFor(() => expect(parked.calls).toHaveLength(1));

    holder.client = createApiClient('http://api.test', { fetch: replacement });
    await rerender({ enabled: true, userId: USER_A });
    await act(async () => {
      parked.calls[0]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
    });

    await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
    expect(parked.calls[0]?.signal?.aborted).toBe(true);
    expect(replacement).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['workspaces', USER_A])).toEqual([OTHER_WORKSPACE]);
    await act(async () => queryClient.clear());
  });

  it('aborts the read in flight when the screen goes away', async () => {
    const { fetchMock, calls } = parkedFetch();
    const { unmount, queryClient } = await setup(fetchMock);
    await waitFor(() => expect(calls).toHaveLength(1));

    await unmount();

    expect(calls[0]?.signal?.aborted).toBe(true);
    await act(async () => queryClient.clear());
  });

  it('drops the list and the cache on a 401 after a success, and stops reading on its own', async () => {
    const fetchMock = queuedFetch(
      () => Response.json({ workspaces: [WORKSPACE] }),
      REFUSAL,
      () => Response.json({ workspaces: [OTHER_WORKSPACE] })
    );
    const { result, queryClient } = await setup(fetchMock);
    await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(false);
    expect(result.current.error).toMatchObject({ status: 401 });
    expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
    // Nothing refetches by itself once the refusal is latched.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The one explicit retry lifts the latch and answers with the new list.
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => queryClient.clear());
  });

  it('treats a 403 as a refusal too', async () => {
    const { result, queryClient } = await setup(
      queuedFetch(() =>
        Response.json({ error: { code: 'forbidden', message: 'No.' } }, { status: 403 })
      )
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toMatchObject({ status: 403 });
    await act(async () => queryClient.clear());
  });

  it('never latches a refusal that arrives for a retired read', async () => {
    const { fetchMock, calls } = parkedFetch();
    const { result, rerender, queryClient } = await setup(fetchMock);
    await waitFor(() => expect(calls).toHaveLength(1));
    await rerender({ enabled: true, userId: USER_B });
    await waitFor(() => expect(calls).toHaveLength(2));

    await act(async () => {
      calls[0]?.resolve(REFUSAL());
      calls[1]?.resolve(Response.json({ workspaces: [OTHER_WORKSPACE] }));
    });

    await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
    expect(result.current.isError).toBe(false);
    await act(async () => queryClient.clear());
  });

  it('rejects a list that names a workspace twice instead of showing it', async () => {
    const { result, queryClient } = await setup(
      queuedFetch(() => Response.json({ workspaces: [WORKSPACE, WORKSPACE] }))
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    await act(async () => queryClient.clear());
  });

  describe('under a selection host', () => {
    type HostState = { sessionId: string | undefined; isSettled: boolean };

    /** Renders the hook under a host whose session and settledness can be changed, then re-rendered. */
    async function setupHosted(fetchMock: FetchMock) {
      const host: HostState = { sessionId: 'session-1', isSettled: true };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 } },
      });
      const client = createApiClient('http://api.test', { fetch: fetchMock });
      const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={client}>
            <WorkspaceSelectionHostProvider
              client={client}
              isSettled={host.isSettled}
              sessionId={host.sessionId}
            >
              {children}
            </WorkspaceSelectionHostProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      );
      // Every list the hook offered on any render, so a single render that shows too much is caught.
      const offered: (WorkspaceListItem[] | undefined)[] = [];
      /** Reads the list and records what this render offers. */
      const useRecordedWorkspaces = (props: HookProps) => {
        const workspaces = useWorkspaces(props);
        offered.push(workspaces.data);
        return workspaces;
      };
      const rendered = await renderHook(useRecordedWorkspaces, {
        wrapper,
        initialProps: { enabled: true, userId: USER_A },
      });
      /** Changes the host, then re-renders the hook for the given user (signed in as A unless told otherwise; null is no user). */
      const changeHost = async (next: Partial<HostState>, userId: string | null = USER_A) => {
        Object.assign(host, next);
        await rendered.rerender({ enabled: true, userId: userId ?? undefined });
      };
      return { ...rendered, queryClient, changeHost, offered };
    }

    it('never shows the list an earlier visit cached when the same session recovers from a disabled stretch', async () => {
      const { fetchMock, calls } = parkedFetch();
      const { result, queryClient, changeHost, offered } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));
      await act(async () => {
        calls[0]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
      });
      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      const rendersBeforeRetire = offered.length;

      await changeHost({ isSettled: false });
      // Retiring clears the cached list at once, not only when the session comes back.
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();

      await changeHost({ isSettled: true });
      await waitFor(() => expect(calls).toHaveLength(2));
      // The recovered visit has read nothing yet: neither the hook nor the cache offers the old membership.
      expect(result.current.data).toBeUndefined();
      expect(result.current.isPending).toBe(true);
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      // No render from the retirement on, including the one that recovers, ever offered the old list.
      expect(offered.slice(rendersBeforeRetire).every((data) => data === undefined)).toBe(true);

      await act(async () => {
        calls[1]?.resolve(Response.json({ workspaces: [OTHER_WORKSPACE] }));
      });
      await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => queryClient.clear());
    });

    it('clears membership that lands in the cache while retired, so recovery never shows it', async () => {
      const { fetchMock, calls } = parkedFetch();
      const { result, queryClient, changeHost, offered } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));
      await changeHost({ isSettled: false });
      const rendersBeforeLanding = offered.length;

      // A late writer fills the key during the unsettled stretch.
      await act(async () => {
        queryClient.setQueryData(['workspaces', USER_A], [WORKSPACE]);
      });
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();

      await changeHost({ isSettled: true });
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(result.current.data).toBeUndefined();
      expect(offered.slice(rendersBeforeLanding).every((data) => data === undefined)).toBe(true);
      await act(async () => queryClient.clear());
    });

    it('does not show a list cached by an earlier mount of the hook until the new mount has read', async () => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
      });
      const first = queuedFetch(() => Response.json({ workspaces: [WORKSPACE] }));
      const { fetchMock, calls } = parkedFetch();
      const wrapperFor = (fetchImpl: FetchMock) => {
        const client = createApiClient('http://api.test', { fetch: fetchImpl });
        /** Provides the query client, api client and a settled host to the hook under test. */
        function Wrapper({ children }: PropsWithChildren) {
          return (
            <QueryClientProvider client={queryClient}>
              <ApiClientProvider client={client}>
                <WorkspaceSelectionHostProvider client={client} isSettled sessionId="session-1">
                  {children}
                </WorkspaceSelectionHostProvider>
              </ApiClientProvider>
            </QueryClientProvider>
          );
        }
        return Wrapper;
      };
      const earlier = await renderHook((props: HookProps) => useWorkspaces(props), {
        wrapper: wrapperFor(first),
        initialProps: { enabled: true, userId: USER_A },
      });
      await waitFor(() => expect(earlier.result.current.data).toEqual([WORKSPACE]));
      await earlier.unmount();

      const offered: (WorkspaceListItem[] | undefined)[] = [];
      /** Reads the list and records what this render offers. */
      const useRecordedWorkspaces = (props: HookProps) => {
        const workspaces = useWorkspaces(props);
        offered.push(workspaces.data);
        return workspaces;
      };
      const later = await renderHook(useRecordedWorkspaces, {
        wrapper: wrapperFor(fetchMock),
        initialProps: { enabled: true, userId: USER_A },
      });

      await waitFor(() => expect(calls).toHaveLength(1));
      expect(later.result.current.data).toBeUndefined();
      expect(offered.every((data) => data === undefined)).toBe(true);
      await later.unmount();
      await act(async () => queryClient.clear());
    });

    it('latches a 401 that answers after readiness changed for the same auth, and keeps it through further readiness changes', async () => {
      const { fetchMock, calls } = parkedFetch({ ignoreAbort: true });
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));

      await changeHost({ isSettled: false });
      await changeHost({ isSettled: true });
      await waitFor(() => expect(calls).toHaveLength(2));

      // The first read was retired by the readiness change, yet its refusal is for the auth still in force.
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
      });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error).toMatchObject({ status: 401 });
      expect(result.current.data).toBeUndefined();

      // The second read answers late with a list; it is not shown and not kept.
      await act(async () => {
        calls[1]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
      });
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();

      // A transient readiness change neither lifts the refusal nor reads again.
      await changeHost({ isSettled: false });
      await changeHost({ isSettled: true });
      expect(result.current.isError).toBe(true);
      expect(result.current.data).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => queryClient.clear());
    });

    it('does not let a refusal for a replaced session latch on the new one', async () => {
      const { fetchMock, calls } = parkedFetch({ ignoreAbort: true });
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));

      await changeHost({ sessionId: 'session-2' });
      await waitFor(() => expect(calls).toHaveLength(2));
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
        calls[1]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
      });

      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      expect(result.current.isError).toBe(false);
      await act(async () => queryClient.clear());
    });

    it('sends nothing for a refetch kept from a retired visit, nor for an invalidation while retired', async () => {
      const fetchMock = queuedFetch(
        () => Response.json({ workspaces: [WORKSPACE] }),
        () => Response.json({ workspaces: [OTHER_WORKSPACE] }),
        () => Response.json({ workspaces: [OTHER_WORKSPACE] })
      );
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      const keptRefetch = result.current.refetch;

      await changeHost({ isSettled: false });
      await act(async () => {
        await keptRefetch();
        await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
        await result.current.refetch();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.current.data).toBeUndefined();

      // Once the session recovers, the old refetch is still retired; only the new visit's own read is sent.
      await changeHost({ isSettled: true });
      await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        await keptRefetch();
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => queryClient.clear());
    });

    /** What a signed-in client sees while the session is re-read: no user and no coherent session. */
    const GAP: Partial<HostState> = { sessionId: undefined, isSettled: false };
    const BACK: Partial<HostState> = { sessionId: 'session-1', isSettled: true };
    const NETWORK_FAILURE = () => {
      throw new TypeError('Network request failed');
    };

    it('stays latched when a retry fails with a 500 or a network error, never replays on its own, and is released only by a successful list', async () => {
      const fetchMock = queuedFetch(
        () => Response.json({ error: { code: 'forbidden', message: 'No.' } }, { status: 403 }),
        FAILURE,
        NETWORK_FAILURE,
        () => Response.json({ workspaces: [WORKSPACE] })
      );
      const { result, queryClient } = await setupHosted(fetchMock);
      await waitFor(() => expect(result.current.error).toMatchObject({ status: 403 }));

      await act(async () => {
        await result.current.refetch();
      });
      expect(result.current.error).toMatchObject({ status: 403 });
      await act(async () => {
        await result.current.refetch();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(result.current.error).toMatchObject({ status: 403 });
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);

      await act(async () => {
        await result.current.refetch();
      });
      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      expect(result.current.isError).toBe(false);
      await act(async () => queryClient.clear());
    });

    it('stays latched when the retry is aborted because the visit ended', async () => {
      const { fetchMock, calls } = parkedFetch();
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
      });
      await waitFor(() => expect(result.current.isError).toBe(true));

      let retry: Promise<unknown> = Promise.resolve();
      await act(async () => {
        retry = result.current.refetch();
      });
      await waitFor(() => expect(calls).toHaveLength(2));
      await changeHost({ isSettled: false });
      await act(async () => {
        await retry;
      });
      await changeHost({ isSettled: true });

      expect(result.current.error).toMatchObject({ status: 401 });
      expect(result.current.data).toBeUndefined();
      expect(calls).toHaveLength(2);
      await act(async () => queryClient.clear());
    });

    it('never lets a success that was already in flight lift a newer denial', async () => {
      const { fetchMock, calls } = parkedFetch({ ignoreAbort: true });
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));
      await changeHost({ isSettled: false });
      await changeHost({ isSettled: true });
      await waitFor(() => expect(calls).toHaveLength(2));
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
      });
      await waitFor(() => expect(result.current.isError).toBe(true));

      let retry: Promise<unknown> = Promise.resolve();
      await act(async () => {
        retry = result.current.refetch();
      });
      await waitFor(() => expect(calls).toHaveLength(3));
      // A newer denial lands while the retry is out, then the retry's own list arrives.
      await act(async () => {
        calls[1]?.resolve(REFUSAL());
      });
      await act(async () => {
        calls[2]?.resolve(Response.json({ workspaces: [WORKSPACE] }));
        await retry;
      });

      expect(result.current.isError).toBe(true);
      expect(result.current.error).toMatchObject({ status: 401 });
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      await act(async () => queryClient.clear());
    });

    it('keeps the confirmed user through a snapshot missing only while the session is re-read, and offers nothing private meanwhile', async () => {
      const fetchMock = queuedFetch(
        () => Response.json({ workspaces: [WORKSPACE] }),
        () => Response.json({ workspaces: [OTHER_WORKSPACE] })
      );
      const { result, queryClient, changeHost, offered } = await setupHosted(fetchMock);
      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      const before = offered.length;

      await changeHost(GAP, null);
      expect(result.current.data).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      await changeHost(BACK);

      await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
      expect(offered.slice(before).filter((data) => data?.[0]?.id === WORKSPACE.id)).toEqual([]);
      await act(async () => queryClient.clear());
    });

    it('latches a 401 that answers during the missing-snapshot gap, and it is still latched when the same user returns', async () => {
      const { fetchMock, calls } = parkedFetch({ ignoreAbort: true });
      const { result, queryClient, changeHost, offered } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));

      await changeHost(GAP, null);
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
      });
      expect(result.current.data).toBeUndefined();
      await changeHost(BACK);

      await waitFor(() => expect(result.current.error).toMatchObject({ status: 401 }));
      expect(result.current.data).toBeUndefined();
      expect(offered.every((data) => data === undefined)).toBe(true);
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(calls).toHaveLength(1);
      await act(async () => queryClient.clear());
    });

    it('treats a genuinely different user after the gap as a new sign-in, unaffected by the first user’s late denial', async () => {
      const { fetchMock, calls } = parkedFetch({ ignoreAbort: true });
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));

      await changeHost(GAP, null);
      await changeHost({ sessionId: 'session-b', isSettled: true }, USER_B);
      await waitFor(() => expect(calls).toHaveLength(2));
      await act(async () => {
        calls[0]?.resolve(REFUSAL());
        calls[1]?.resolve(Response.json({ workspaces: [OTHER_WORKSPACE] }));
      });

      await waitFor(() => expect(result.current.data).toEqual([OTHER_WORKSPACE]));
      expect(result.current.isError).toBe(false);
      expect(queryClient.getQueryData(['workspaces', USER_A])).toBeUndefined();
      await act(async () => queryClient.clear());
    });

    it('treats a settled sign-out as the end of the sign-in, so a refusal does not follow the user back', async () => {
      const fetchMock = queuedFetch(
        () => REFUSAL(),
        () => Response.json({ workspaces: [WORKSPACE] })
      );
      const { result, queryClient, changeHost } = await setupHosted(fetchMock);
      await waitFor(() => expect(result.current.isError).toBe(true));

      await changeHost({ sessionId: undefined, isSettled: true }, null);
      await changeHost({ sessionId: 'session-2', isSettled: true });

      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => queryClient.clear());
    });

    it('keeps a list the create flow published in the visit, and shows it before the list read answers', async () => {
      const { fetchMock, calls } = parkedFetch();
      const { result, queryClient } = await setupHosted(fetchMock);
      await waitFor(() => expect(calls).toHaveLength(1));

      await act(async () => {
        await queryClient.cancelQueries({ queryKey: ['workspaces', USER_A], exact: true });
        queryClient.setQueryData(['workspaces', USER_A], [WORKSPACE]);
      });

      await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
      await act(async () => queryClient.clear());
    });
  });
});
