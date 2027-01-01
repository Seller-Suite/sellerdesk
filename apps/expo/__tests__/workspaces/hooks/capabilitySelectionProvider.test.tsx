import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import {
  ACME_WORKSPACE,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
  createMemoryStorage,
} from '../../utils/shellTestProviders';

const mockSession = {
  data: {
    user: { id: SELLER_USER_ID },
    session: { id: 'synthetic-session', userId: SELLER_USER_ID },
  },
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));

const connection = { getSnapshot: () => 1, subscribe: () => () => undefined };
function useProbe() {
  return {
    context: useWorkspaceContext(),
    controller: useWorkspaceWriteCapabilities({
      enabled: true,
      visitId: 'same-opening',
      connection,
    }),
  };
}

async function setup() {
  const value: WorkspaceWriteCapabilities = {
    workspaceId: ACME_WORKSPACE.id,
    memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
    permissions: ACME_WORKSPACE.permissions,
    currency: 'INR',
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  };
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    Response.json(value)
  );
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { storage } = createMemoryStorage();
  const workspaces = [ACME_WORKSPACE, GLOBEX_WORKSPACE];
  let host: { sessionId: string; client: object; isSettled: boolean } | null = {
    sessionId: mockSession.data.session.id,
    client,
    isSettled: true,
  };
  let providerUserId = SELLER_USER_ID;
  const wrapper = ({ children }: PropsWithChildren) => {
    const provider = (
      <WorkspaceProvider storage={storage} userId={providerUserId} workspaces={workspaces}>
        {children}
      </WorkspaceProvider>
    );
    return (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          {host ? (
            <WorkspaceSelectionHostProvider {...host}>{provider}</WorkspaceSelectionHostProvider>
          ) : (
            provider
          )}
        </ApiClientProvider>
      </QueryClientProvider>
    );
  };
  const rendered = await renderHook(useProbe, { wrapper });
  return {
    ...rendered,
    value,
    fetchMock,
    queryClient,
    client,
    setHost: (next: typeof host) => {
      host = next;
    },
    setProviderUser: (next: string) => {
      providerUserId = next;
    },
  };
}

it('the real canonical W30 WorkspaceProvider retires old capability proofs synchronously on same-tick A→B→A selection', async () => {
  const { result, unmount, value, fetchMock, queryClient } = await setup();
  await waitFor(() => expect(result.current.controller.capability).toEqual(value));
  const oldProof = result.current.controller.capability;
  const oldIsCurrent = result.current.controller.isCurrent;
  const oldRefresh = result.current.controller.refresh;
  const choose = result.current.context.selectWorkspace;
  const before = result.current.context.selectionProof?.getSnapshot();
  expect(before?.workspaceId).toBe(ACME_WORKSPACE.id);
  await act(async () => {
    choose(GLOBEX_WORKSPACE.id);
    expect(result.current.context.selectionProof?.getSnapshot()).toBeNull();
    expect(oldIsCurrent(oldProof)).toBe(false);
    const refusedBefore = oldRefresh();
    choose(ACME_WORKSPACE.id);
    const refusedAfter = oldRefresh();
    expect(await refusedBefore).toBeNull();
    expect(await refusedAfter).toBeNull();
  });
  await waitFor(() => expect(result.current.controller.capability).toEqual(value));
  expect(result.current.context.selectionProof?.getSnapshot()?.generation).toBeGreaterThan(
    before?.generation ?? 0
  );
  expect(oldIsCurrent(oldProof)).toBe(false);
  expect(await oldRefresh()).toBeNull();
  // The only new read is for the fresh, committed final selection, not a retained callback.
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls.every(([url]) => String(url).includes(ACME_WORKSPACE.id))).toBe(true);
  await unmount();
  queryClient.clear();
});

it('opt-in private proof refuses standalone or mismatched user/session/client even with identical workspace and grants, then accepts only fresh canonical host', async () => {
  const {
    result,
    rerender,
    unmount,
    value,
    fetchMock,
    queryClient,
    client,
    setHost,
    setProviderUser,
  } = await setup();
  await waitFor(() => expect(result.current.controller.capability).toEqual(value));
  const retired = result.current.controller.refresh;
  const originalHost = { sessionId: mockSession.data.session.id, client, isSettled: true };
  const wrongClient = createApiClient('http://api.test', { fetch: fetchMock });

  for (const invalidHost of [
    null,
    { ...originalHost, sessionId: 'different-session' },
    { ...originalHost, client: wrongClient },
    { ...originalHost, isSettled: false },
  ]) {
    setHost(invalidHost);
    await rerender(undefined);
    expect(result.current.controller.capability).toBeNull();
    expect(await result.current.controller.refresh()).toBeNull();
    expect(await retired()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }
  setHost(originalHost);
  setProviderUser('different-provider-user');
  await rerender(undefined);
  expect(result.current.controller.capability).toBeNull();
  expect(await result.current.controller.refresh()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  setProviderUser(SELLER_USER_ID);
  await rerender(undefined);
  await waitFor(() => expect(result.current.controller.capability).toEqual(value));
  expect(await retired()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await unmount();
  queryClient.clear();
});
