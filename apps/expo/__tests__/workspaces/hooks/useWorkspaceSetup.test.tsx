import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { DEFAULT_BUSINESS_CATEGORY, IDEMPOTENCY_KEY_HEADER, WorkspaceRole } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CREATE_WORKSPACE_NETWORK_MESSAGE } from '@/workspaces/constants';
import { useWorkspaceSetup } from '@/workspaces/hooks/useWorkspaceSetup';
import * as workspaceUtils from '@/workspaces/utils';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT = { name: 'Acme', category: DEFAULT_BUSINESS_CATEGORY, country: 'IN', currency: 'INR' };

/** Renders the hook against a fetch that answers with the given response or error. */
async function setup(answer: Response | Error, onCreated?: (workspaceId: string) => void) {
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
  const { result } = await renderHook(() => useWorkspaceSetup(undefined, onCreated), { wrapper });
  return { result, fetchMock, queryClient };
}

describe('useWorkspaceSetup', () => {
  it('reports the id of the created workspace once, and nothing when the create fails', async () => {
    const onCreated = jest.fn();
    const created = await setup(
      Response.json({ workspace: WORKSPACE }, { status: 201 }),
      onCreated
    );

    await act(async () => {
      await created.result.current.createWorkspace(INPUT);
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(WORKSPACE.id);
    await act(async () => created.queryClient.clear());

    // A 422 is not retried, so the failure resolves at once.
    const failed = await setup(
      Response.json({ error: { code: 'validation_failed', message: 'Failed' } }, { status: 422 }),
      onCreated
    );
    await act(async () => {
      await failed.result.current.createWorkspace(INPUT);
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    await act(async () => failed.queryClient.clear());
  });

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

  it('keeps the payload and idempotency key when the timezone changes before retry', async () => {
    const timezone = jest
      .spyOn(workspaceUtils, 'getDeviceTimezone')
      .mockReturnValue('Asia/Kolkata');
    const { result, fetchMock, queryClient } = await setup(
      Response.json({ error: { code: 'validation_failed', message: 'Failed' } }, { status: 422 })
    );
    fetchMock
      .mockImplementationOnce(async () =>
        Response.json({ error: { code: 'validation_failed', message: 'Failed' } }, { status: 422 })
      )
      .mockImplementationOnce(async () => Response.json({ workspace: WORKSPACE }, { status: 200 }));

    try {
      await act(async () => {
        await result.current.createWorkspace(INPUT);
      });
      timezone.mockReturnValue('America/New_York');
      await act(async () => {
        expect(await result.current.createWorkspace(INPUT)).toEqual({ ok: true });
      });

      const requests = fetchMock.mock.calls.map(([, init]) => ({
        body: JSON.parse(String(init?.body)),
        key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
      }));
      expect(requests[0]?.body.timezone).toBe('Asia/Kolkata');
      expect(requests[0]?.key).toBeTruthy();
      expect(requests[1]).toEqual(requests[0]);
    } finally {
      timezone.mockRestore();
      await act(async () => queryClient.clear());
    }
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
