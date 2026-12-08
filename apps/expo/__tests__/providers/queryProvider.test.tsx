import { ApiError } from '@repo/api-client';
import { focusManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react-native';
import { useEffect } from 'react';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { QueryProvider, createQueryClient } from '@/providers/queryProvider';
import { shouldRetryQuery } from '@/providers/utils';

const probed: { client?: QueryClient } = {};

// Exposes the provided query client to the test.
function ClientProbe() {
  const client = useQueryClient();
  useEffect(() => {
    probed.client = client;
  }, [client]);
  return <Text>has client</Text>;
}

describe('QueryProvider', () => {
  afterEach(() => {
    probed.client = undefined;
    jest.restoreAllMocks();
  });

  it('provides a query client to descendants', async () => {
    await render(
      <QueryProvider>
        <ClientProbe />
      </QueryProvider>
    );

    expect(screen.getByText('has client')).toBeOnTheScreen();
  });

  it('never retries mutations and applies the bounded query retry policy', () => {
    const defaults = createQueryClient().getDefaultOptions();

    expect(defaults.mutations?.retry).toBe(false);
    expect(defaults.queries?.retry).toBe(shouldRetryQuery);
  });

  it('marks the app focused when the native app becomes active', async () => {
    let onChange: (state: AppStateStatus) => void = () => undefined;
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onChange = listener;
      return { remove };
    });
    const setFocused = jest.spyOn(focusManager, 'setFocused');

    const view = await render(
      <QueryProvider>
        <ClientProbe />
      </QueryProvider>
    );
    await act(async () => onChange('background'));
    await act(async () => onChange('active'));

    expect(setFocused).toHaveBeenNthCalledWith(1, false);
    expect(setFocused).toHaveBeenNthCalledWith(2, true);

    await view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('keeps the cache when a user signs in for the first time', async () => {
    const view = await render(
      <QueryProvider userId={undefined}>
        <ClientProbe />
      </QueryProvider>
    );
    probed.client?.setQueryData(['workspaces', 'pending'], ['fetching']);

    await view.rerender(
      <QueryProvider userId="user-a">
        <ClientProbe />
      </QueryProvider>
    );

    expect(probed.client?.getQueryData(['workspaces', 'pending'])).toEqual(['fetching']);
  });

  it('clears the cache when the signed-in user changes or signs out, not on first render', async () => {
    const view = await render(
      <QueryProvider userId="user-a">
        <ClientProbe />
      </QueryProvider>
    );
    probed.client?.setQueryData(['inbox', 'counts', 'ws-1'], { all: 1 });

    await view.rerender(
      <QueryProvider userId="user-a">
        <ClientProbe />
      </QueryProvider>
    );
    expect(probed.client?.getQueryData(['inbox', 'counts', 'ws-1'])).toEqual({ all: 1 });

    await view.rerender(
      <QueryProvider userId={undefined}>
        <ClientProbe />
      </QueryProvider>
    );
    expect(probed.client?.getQueryData(['inbox', 'counts', 'ws-1'])).toBeUndefined();
  });
});

describe('shouldRetryQuery', () => {
  const apiError = (status: number) => new ApiError(status, 'x', 'x');

  it('retries network errors, 5xx and 429 up to the bound', () => {
    expect(shouldRetryQuery(0, new TypeError('Network request failed'))).toBe(true);
    expect(shouldRetryQuery(1, apiError(503))).toBe(true);
    expect(shouldRetryQuery(0, apiError(429))).toBe(true);
    expect(shouldRetryQuery(2, apiError(503))).toBe(false);
  });

  it('does not retry other 4xx responses', () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(shouldRetryQuery(0, apiError(status))).toBe(false);
    }
  });
});
