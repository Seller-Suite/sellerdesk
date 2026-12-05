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

  it('does not read a flat body as the envelope', async () => {
    const error = await toApiError(
      Response.json({ code: 'invalid_code', message: 'That code is not correct.' }, { status: 400 })
    );

    expect(error).toMatchObject({ status: 400, code: 'unknown_error', message: 'Request failed' });
    expect(error.retryAfterSeconds).toBeUndefined();
    expect(error.fields).toBeUndefined();
  });

  it('keeps the retry delay and field errors from the envelope', async () => {
    const error = await toApiError(
      Response.json(
        {
          error: {
            code: 'too_many_attempts',
            message: 'Too many attempts.',
            retryAfterSeconds: 900,
            fields: { code: 'Enter the 6-digit code.' },
          },
        },
        { status: 429 }
      )
    );

    expect(error).toMatchObject({
      status: 429,
      code: 'too_many_attempts',
      message: 'Too many attempts.',
      retryAfterSeconds: 900,
      fields: { code: 'Enter the 6-digit code.' },
    });
  });
});

describe('hc client error handling', () => {
  it('surfaces the code of a validation error from the envelope', async () => {
    const fetchMock = createFetchMock(
      Response.json(
        {
          error: {
            code: 'validation_failed',
            message: 'Enter a valid email address.',
            fields: { email: 'Enter a valid email address.' },
          },
        },
        { status: 400 }
      )
    );
    const client = createApiClient('http://api.test', { fetch: fetchMock });

    const response = await client.health.$get();
    expect(response.ok).toBe(false);
    const error = await toApiError(response);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'validation_failed',
      message: 'Enter a valid email address.',
      fields: { email: 'Enter a valid email address.' },
    });
  });
});
