import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useWorkspaces } from '@/workspaces/hooks/useWorkspaces';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};

/** Renders the hook against a fetch that answers with the given response. */
async function setup(response: Response, enabled = true) {
  const fetchMock = jest.fn(async () => response);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(() => useWorkspaces({ enabled }), { wrapper });
  return { ...rendered, fetchMock, queryClient };
}

describe('useWorkspaces', () => {
  it('loads the signed-in user’s workspaces', async () => {
    const { result, queryClient } = await setup(Response.json({ workspaces: [WORKSPACE] }));

    await waitFor(() => expect(result.current.data).toEqual([WORKSPACE]));
    await act(async () => queryClient.clear());
  });

  it('does not call the API while disabled', async () => {
    const { fetchMock, result, queryClient } = await setup(
      Response.json({ workspaces: [] }),
      false
    );

    expect(result.current.isPending).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => queryClient.clear());
  });

  it('surfaces a failed load as an error instead of an empty list', async () => {
    const { result, queryClient } = await setup(
      Response.json({ error: { code: 'internal_error', message: 'Failed' } }, { status: 500 })
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    await act(async () => queryClient.clear());
  });
});
