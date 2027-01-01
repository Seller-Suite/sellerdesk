import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { DEFAULT_BUSINESS_CATEGORY, IDEMPOTENCY_KEY_HEADER, WorkspaceRole } from '@repo/contracts';
import {
  MutationCache,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { createRootSessionAuthority, type RootSessionProof } from '@/auth/rootSessionAuthority';
import { SetupSessionContext, useWorkspaceSetup } from '@/workspaces/hooks/useWorkspaceSetup';

const SELLER = 'TEST-ONLY owner of rejected workspace attempt';
const SESSION = 'TEST-ONLY active session';
const INPUT = {
  name: 'TEST-ONLY workspace',
  category: DEFAULT_BUSINESS_CATEGORY,
  country: 'IN',
  currency: 'INR',
};
const OTHER_INPUT = { ...INPUT, name: 'TEST-ONLY changed workspace' };
const workspace = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: INPUT.name,
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('a retired first rejection cannot erase a successor flight that claimed the same key before dispatch', async () => {
  const previousOnline = onlineManager.isOnline();
  onlineManager.setOnline(true);
  const settled = {
    data: { user: { id: SELLER }, session: { id: SESSION, userId: SELLER } },
    isPending: false,
    isRefetching: false,
  };
  let raw = settled;
  const atom = { get: () => raw, listen: () => () => undefined };
  const authority = createRootSessionAuthority(atom);
  let proof = authority.getSnapshot();
  const isCurrent = (opening: RootSessionProof | undefined) =>
    opening === proof && authority.getSnapshot() === opening;

  const bodyRead = deferred<void>();
  const rejectedBody = deferred<unknown>();
  const pausedClaim = deferred<void>();
  const resumeClaim = deferred<void>();
  const first = Response.json({}, { status: 422 });
  // The first response arrived while A was current. Its body decoding is still in progress when A retires.
  Object.defineProperty(first, 'json', {
    value: () => {
      bodyRead.resolve(undefined);
      return rejectedBody.promise;
    },
  });
  const keys: (string | null)[] = [];
  const fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER));
    if (keys.length === 1) return first;
    return Response.json({ workspace }, { status: 201 });
  });
  const client = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: {
      usesBrowserCookies: true,
      captureRequestCurrent: () => {
        const opening = authority.getSnapshot();
        return () => isCurrent(opening);
      },
    },
  });
  let claims = 0;
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } },
    mutationCache: new MutationCache({
      onMutate: async () => {
        claims += 1;
        if (claims === 2) {
          pausedClaim.resolve(undefined);
          await resumeClaim.promise;
        }
      },
    }),
  });
  const onCreated = jest.fn(() => true);
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={cache}>
      <ApiClientProvider client={client}>
        <RootSessionDispatchProvider proof={proof} isCurrent={isCurrent}>
          <SetupSessionContext.Provider value={SESSION}>{children}</SetupSessionContext.Provider>
        </RootSessionDispatchProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  type Outcome = Awaited<ReturnType<ReturnType<typeof useWorkspaceSetup>['createWorkspace']>>;
  const view = await renderHook(() => useWorkspaceSetup(SELLER, onCreated), { wrapper });
  let firstResult!: Promise<Outcome>;
  let successor!: Promise<Outcome>;
  try {
    await act(async () => {
      firstResult = view.result.current.createWorkspace(INPUT);
      await bodyRead.promise;
    });
    // Exact A → unsettled → same A identity with a new root epoch, as seen by the real authority store.
    raw = { ...settled, isRefetching: true };
    authority.getSnapshot();
    raw = settled;
    proof = authority.getSnapshot();
    await view.rerender(undefined);
    await act(async () => {
      successor = view.result.current.createWorkspace(INPUT);
      await pausedClaim.promise;
    });
    expect(keys).toHaveLength(1);
    await act(async () => {
      rejectedBody.resolve({ error: { code: 'validation_failed', message: 'TEST-ONLY rejected' } });
      expect(await firstResult).toMatchObject({ ok: false });
    });

    // A third press must not be able to invent a new key while the successor has the in-flight claim.
    let changed!: Outcome;
    await act(async () => {
      changed = await view.result.current.createWorkspace(OTHER_INPUT);
    });
    const sentWhileClaimed = keys.length;
    await act(async () => {
      resumeClaim.resolve(undefined);
      await successor;
    });
    expect(changed).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('already being created') },
    });
    expect(sentWhileClaimed).toBe(1);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(onCreated).toHaveBeenCalledTimes(1);
  } finally {
    resumeClaim.resolve(undefined);
    rejectedBody.resolve({ error: { code: 'validation_failed', message: 'TEST-ONLY rejected' } });
    await view.unmount();
    cache.clear();
    onlineManager.setOnline(previousOnline);
  }
});
