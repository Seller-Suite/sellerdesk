import { refreshInboxFirstPage } from '@/inbox/lifecycle/firstPage';
import { QueryClient } from '@tanstack/react-query';

const queryKey = ['inbox', 'seller', 'workspace', 1, 'timeline'] as const;
const next = (page: { cursor: string | null }) => page.cursor ?? undefined;
const old = {
  pages: [
    { cursor: 'first', rows: [1] },
    { cursor: 'second', rows: [2] },
  ],
  pageParams: [undefined, 'first'],
};

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  queryClient.setQueryData(queryKey, old);
  return queryClient;
}

it('issues one exact head read, preserves a compatible tail, then restarts on a changed boundary', async () => {
  const queryClient = setup();
  const read = jest.fn(async () => ({ cursor: 'first', rows: [9] }));
  await refreshInboxFirstPage({ queryClient, queryKey, read, next, isCurrent: () => true });
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]).toEqual([undefined, expect.any(AbortSignal)]);
  expect(queryClient.getQueryData(queryKey)).toEqual({
    pages: [{ cursor: 'first', rows: [9] }, old.pages[1]],
    pageParams: old.pageParams,
  });
  read.mockResolvedValue({ cursor: 'changed', rows: [10] });
  await refreshInboxFirstPage({ queryClient, queryKey, read, next, isCurrent: () => true });
  expect(queryClient.getQueryData(queryKey)).toEqual({
    pages: [{ cursor: 'changed', rows: [10] }],
    pageParams: [undefined],
  });
  queryClient.clear();
});

it('does not issue another head read while an exact reader is in flight; retirement prevents tail writes', async () => {
  const queryClient = setup();
  let release: (value: { cursor: string; rows: number[] }) => void = () => {};
  let current = true;
  const read = jest.fn(
    () =>
      new Promise<{ cursor: string; rows: number[] }>((resolve) => {
        release = resolve;
      })
  );
  const first = refreshInboxFirstPage({
    queryClient,
    queryKey,
    read,
    next,
    isCurrent: () => current,
  });
  await refreshInboxFirstPage({ queryClient, queryKey, read, next, isCurrent: () => current });
  expect(read).toHaveBeenCalledTimes(1);
  current = false;
  queryClient.removeQueries({ queryKey, exact: true });
  release({ cursor: 'first', rows: [99] });
  await first.catch(() => undefined);
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  await refreshInboxFirstPage({ queryClient, queryKey, read, next, isCurrent: () => current });
  expect(read).toHaveBeenCalledTimes(1);
  queryClient.clear();
});
