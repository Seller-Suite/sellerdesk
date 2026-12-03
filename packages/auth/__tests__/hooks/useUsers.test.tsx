import { renderHook } from '@testing-library/react-native';
import { ApiError, createApiClient, useApiClient } from '@repo/api-client';
import { useQuery } from '@tanstack/react-query';

import { useUsers } from '../../src/hooks/useUsers';

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: jest.fn(),
}));
jest.mock('@tanstack/react-query', () => ({ useQuery: jest.fn() }));

it('isolates admin pages, forwards cancellation, and retries only transient failures', async () => {
  const get = jest
    .fn()
    .mockResolvedValueOnce(Response.json({ users: [] }))
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
    );
  jest
    .mocked(useApiClient)
    .mockReturnValue(createApiClient('https://api.example.test', { fetch: get }));
  await renderHook(() => useUsers('admin-1', 2));

  const options = jest.mocked(useQuery).mock.calls[0]?.[0];
  expect(options?.queryKey).toEqual(['admin', 'users', 'admin-1', 2]);
  const signal = new AbortController().signal;
  const query = options?.queryFn;
  if (typeof query !== 'function') throw new Error('Expected a query function.');
  const context = { signal } as Parameters<typeof query>[0];
  await expect(query(context)).resolves.toEqual({ users: [] });
  expect(get).toHaveBeenCalledWith(
    'https://api.example.test/api/auth/admin/users?page=2',
    expect.objectContaining({ signal })
  );
  await expect(query(context)).rejects.toMatchObject({ status: 403 });

  const retry = options?.retry;
  if (typeof retry !== 'function') throw new Error('Expected a retry policy.');
  expect(retry(0, new ApiError(403, 'FORBIDDEN', 'Forbidden'))).toBe(false);
  expect(retry(1, new ApiError(503, 'UNAVAILABLE', 'Unavailable'))).toBe(true);
  expect(retry(2, new Error('offline'))).toBe(false);
});
