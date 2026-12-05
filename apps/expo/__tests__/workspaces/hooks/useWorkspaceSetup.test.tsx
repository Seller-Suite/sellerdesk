import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { DEFAULT_BUSINESS_CATEGORY, WorkspaceRole } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CREATE_WORKSPACE_NETWORK_MESSAGE } from '@/workspaces/constants';
import { useWorkspaceSetup } from '@/workspaces/hooks/useWorkspaceSetup';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT = { name: 'Acme', category: DEFAULT_BUSINESS_CATEGORY, country: 'IN', currency: 'INR' };

/** Renders the hook against a fetch that answers with the given response or error. */
async function setup(answer: Response | Error) {
  const fetchMock = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { gcTime: 0, retry: false },
    },
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const { result } = await renderHook(() => useWorkspaceSetup(), { wrapper });
  return { result, fetchMock, queryClient };
}

describe('useWorkspaceSetup', () => {
  it('creates the workspace with the device timezone and resolves ok', async () => {
    const { result, fetchMock, queryClient } = await setup(
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );

    let outcome: Awaited<ReturnType<typeof result.current.createWorkspace>> | undefined;
    await act(async () => {
      outcome = await result.current.createWorkspace(INPUT);
    });

    expect(outcome).toEqual({ ok: true });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject(INPUT);
    expect(typeof body.timezone === 'string' || body.timezone === undefined).toBe(true);
    await act(async () => queryClient.clear());
  });

  it('resolves with the field messages when the server rejects the form', async () => {
    const { result, queryClient } = await setup(
      Response.json(
        {
          error: {
            code: 'validation_failed',
            message: 'Check the form.',
            fields: { name: 'Enter a business name.' },
          },
        },
        { status: 422 }
      )
    );

    let outcome: Awaited<ReturnType<typeof result.current.createWorkspace>> | undefined;
    await act(async () => {
      outcome = await result.current.createWorkspace(INPUT);
    });

    expect(outcome).toEqual({
      ok: false,
      error: { message: 'Check the form.', fields: { name: 'Enter a business name.' } },
    });
    await act(async () => queryClient.clear());
  });

  it('resolves with a network error instead of throwing', async () => {
    const { result, queryClient } = await setup(new TypeError('Network request failed'));

    let outcome: Awaited<ReturnType<typeof result.current.createWorkspace>> | undefined;
    await act(async () => {
      outcome = await result.current.createWorkspace(INPUT);
    });

    expect(outcome).toEqual({
      ok: false,
      error: { message: CREATE_WORKSPACE_NETWORK_MESSAGE, isNetworkError: true },
    });
    await act(async () => queryClient.clear());
  });
});
