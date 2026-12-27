import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { useSocialProviders } from '@/auth/hooks/useSocialProviders';

// Builds a fetch mock that answers every request with the given response.
function createFetchMock(response: Response | Promise<Response>) {
  return jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response);
}

// Wraps the hook with the fetch mock and disables query retries and garbage collection timers.
function createWrapper(fetchMock: ReturnType<typeof createFetchMock>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const apiClient = createApiClient('http://api.test', { fetch: fetchMock });

  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={apiClient}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
  };
}

describe('useSocialProviders', () => {
  it('returns the providers the API has configured', async () => {
    const response = Promise.withResolvers<Response>();
    const fetchMock = createFetchMock(response.promise);
    const { result } = await renderHook(() => useSocialProviders(), {
      wrapper: createWrapper(fetchMock),
    });

    expect(result.current).toEqual(['google', 'facebook']);
    response.resolve(Response.json({ providers: ['google'] }));
    await waitFor(() => expect(result.current).toEqual(['google']));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://api.test/api/auth/providers');
  });

  it('keeps assuming every provider when the request fails, so a tap attempts sign-in', async () => {
    const fetchMock = createFetchMock(
      Response.json({ error: { code: 'INTERNAL', message: 'Unavailable' } }, { status: 500 })
    );
    const { result } = await renderHook(() => useSocialProviders(), {
      wrapper: createWrapper(fetchMock),
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current).toEqual(['google', 'facebook']);
  });
});
