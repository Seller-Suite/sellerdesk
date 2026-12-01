import { render, renderHook, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ApiClientProvider, ApiError, createApiClient, toApiError, useApiClient } from '../src';

function createFetchMock(response: Response) {
  return jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response);
}

describe('createApiClient', () => {
  it('sends requests to the configured base URL', async () => {
    const fetchMock = createFetchMock(Response.json({ status: 'ok' }));
    const client = createApiClient('http://api.test', { fetch: fetchMock });

    const response = await client.health.$get();

    expect(await response.json()).toEqual({ status: 'ok' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://api.test/health');
  });

  it('works without a custom fetch', () => {
    expect(createApiClient('http://api.test')).toBeDefined();
  });
});

describe('ApiClientProvider', () => {
  it('provides the client to descendants', async () => {
    const client = createApiClient('http://api.test', {
      fetch: createFetchMock(Response.json({})),
    });

    function Probe() {
      return <Text>{useApiClient() === client ? 'same client' : 'different client'}</Text>;
    }

    await render(
      <ApiClientProvider client={client}>
        <Probe />
      </ApiClientProvider>
    );

    expect(screen.getByText('same client')).toBeOnTheScreen();
  });

  it('throws when used outside the provider', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(renderHook(() => useApiClient())).rejects.toThrow(
      'useApiClient must be used within an ApiClientProvider'
    );
    consoleError.mockRestore();
  });
});

describe('toApiError', () => {
  it('parses the shared error envelope', async () => {
    const error = await toApiError(
      Response.json({ error: { code: 'email_taken', message: 'Taken' } }, { status: 409 })
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'email_taken', message: 'Taken' });
  });

  it('falls back when the body is not the expected shape', async () => {
    const error = await toApiError(new Response('<html>bad gateway</html>', { status: 502 }));

    expect(error).toMatchObject({ status: 502, code: 'unknown_error', message: 'Request failed' });
  });
});
