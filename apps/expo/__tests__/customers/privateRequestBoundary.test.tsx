import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import CustomersRoute from '@/app/(workspace)/customers';

import { TEST_LIST_PAGE } from '../utils/customerFixtures';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const USER = 'TEST-ONLY-user';
const mockWorkspace = { id: WORKSPACE, permissions: ['inbox.read'] };

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: false,
      isRefetching: false,
      data: { user: { id: USER }, session: { id: 'TEST-ONLY-session', userId: USER } },
    }),
  },
}));

/** Mounts the actual customer route with the real typed client over synthetic fetch only. */
async function mountRoute(responses: Response[]) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  responses.forEach((response) => fetchMock.mockResolvedValueOnce(response));
  const client = createApiClient('https://api-boundary.example.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie: () => 'session=TEST-ONLY-current' },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ApiClientProvider>
      </ThemeModeProvider>
    );
  }
  const rendered = await render(<CustomersRoute />, { wrapper: Wrapper });
  return { fetchMock, queryClient, rendered };
}

describe('mounted private request boundary', () => {
  it('shows a generic error and retries only on explicit press through the typed client', async () => {
    const { fetchMock, queryClient, rendered } = await mountRoute([
      new Response('TEST-ONLY raw database failure', { status: 502 }),
      Response.json(TEST_LIST_PAGE),
    ]);
    try {
      expect(await screen.findByText('Could not load customers.')).toBeTruthy();
      expect(screen.queryByText(/raw database failure/)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('button', { name: 'View TEST-ONLY Asha Buyer' })).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await rendered.unmount();
      queryClient.clear();
    }
  });

  it('does not expose a refusal body or offer a retry of the denied request', async () => {
    const { fetchMock, queryClient, rendered } = await mountRoute([
      Response.json(
        { error: { code: 'forbidden', message: 'TEST-ONLY private refusal' } },
        { status: 403 }
      ),
    ]);
    try {
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have access to customers in this workspace.'
      );
      expect(screen.queryByText(/private refusal/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await rendered.unmount();
      queryClient.clear();
    }
  });
});
