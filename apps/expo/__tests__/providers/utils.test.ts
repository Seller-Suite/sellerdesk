import { QueryClient } from '@tanstack/react-query';

import { clearQueriesForOtherWorkspaces, isScopedToOtherWorkspace } from '@/providers/utils';

describe('isScopedToOtherWorkspace', () => {
  it('flags only keys whose workspace id differs', () => {
    expect(isScopedToOtherWorkspace(['inbox', 'counts', 'ws-1'], 'ws-2')).toBe(true);
    expect(isScopedToOtherWorkspace(['inbox', 'counts', 'ws-2'], 'ws-2')).toBe(false);
  });

  it('keeps keys that carry no workspace id', () => {
    expect(isScopedToOtherWorkspace(['workspaces', 'user-1'], 'ws-2')).toBe(false);
    expect(isScopedToOtherWorkspace(['auth', 'socialProviders'], 'ws-2')).toBe(false);
  });
});

describe('clearQueriesForOtherWorkspaces', () => {
  it('removes queries of other workspaces and keeps the rest', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['inbox', 'counts', 'ws-1'], 1);
    queryClient.setQueryData(['inbox', 'counts', 'ws-2'], 2);
    queryClient.setQueryData(['workspaces', 'user-1'], []);

    clearQueriesForOtherWorkspaces(queryClient, 'ws-2');

    expect(queryClient.getQueryData(['inbox', 'counts', 'ws-1'])).toBeUndefined();
    expect(queryClient.getQueryData(['inbox', 'counts', 'ws-2'])).toBe(2);
    expect(queryClient.getQueryData(['workspaces', 'user-1'])).toEqual([]);
  });
});
