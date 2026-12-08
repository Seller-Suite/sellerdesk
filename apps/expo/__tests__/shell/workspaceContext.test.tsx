import { act, renderHook, waitFor } from '@testing-library/react-native';

import { buildSelectedWorkspaceStorageKey } from '../../src/shell/utils';
import { useWorkspaceContext } from '../../src/shell/workspaceContext';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  OTHER_USER_ID,
  SELLER_USER_ID,
} from '../utils/shellTestProviders';

const SELLER_KEY = buildSelectedWorkspaceStorageKey(SELLER_USER_ID);
const OTHER_KEY = buildSelectedWorkspaceStorageKey(OTHER_USER_ID);
const WORKSPACES = [ACME_WORKSPACE, GLOBEX_WORKSPACE];

describe('WorkspaceProvider', () => {
  it('restores the business this person saved, once the saved id has been read', async () => {
    const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: WORKSPACES,
    });

    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });

    await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
    expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
    expect(storage.read).toHaveBeenCalledWith(SELLER_KEY);
  });

  it('falls back to the first business when the saved one is no longer in the list', async () => {
    const { storage } = createMemoryStorage({ [SELLER_KEY]: 'workspace-that-was-removed' });
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: WORKSPACES,
    });

    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });

    await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
    expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
  });

  it('never applies one person’s saved business to another person', async () => {
    const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: WORKSPACES,
      userId: OTHER_USER_ID,
    });

    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });

    await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
    expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
    expect(storage.read).toHaveBeenCalledWith(OTHER_KEY);
    expect(storage.read).not.toHaveBeenCalledWith(SELLER_KEY);
  });

  it('saves a switch under this person’s key, and a new session restores it', async () => {
    const { storage, values } = createMemoryStorage();
    const queryClient = createTestQueryClient();
    const wrapper = createShellTestWrapper({ queryClient, storage, workspaces: WORKSPACES });

    const first = await renderHook(() => useWorkspaceContext(), { wrapper });
    await waitFor(() => expect(first.result.current.isSelectionReady).toBe(true));
    await act(async () => first.result.current.selectWorkspace(GLOBEX_WORKSPACE.id));

    expect(first.result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
    expect(storage.write).toHaveBeenCalledWith(SELLER_KEY, GLOBEX_WORKSPACE.id);
    expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);

    // A second mount reads the saved id the way a later session would.
    const second = await renderHook(() => useWorkspaceContext(), {
      wrapper: createShellTestWrapper({
        queryClient: createTestQueryClient(),
        storage,
        workspaces: WORKSPACES,
      }),
    });
    await waitFor(() => expect(second.result.current.isSelectionReady).toBe(true));
    expect(second.result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
  });

  it('clears cached queries of the other businesses on a switch, and keeps the selected one and the list', async () => {
    const { storage } = createMemoryStorage();
    const queryClient = createTestQueryClient();
    const wrapper = createShellTestWrapper({ queryClient, storage, workspaces: WORKSPACES });
    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });
    await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

    queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 2 });
    queryClient.setQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id], { unread: 5 });
    queryClient.setQueryData(['workspaces', SELLER_USER_ID], WORKSPACES);
    await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));

    expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toBeUndefined();
    expect(queryClient.getQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id])).toEqual({
      unread: 5,
    });
    expect(queryClient.getQueryData(['workspaces', SELLER_USER_ID])).toEqual(WORKSPACES);
  });

  it('keeps the shell waiting while the saved id is still being read', async () => {
    const { storage } = createMemoryStorage();
    storage.read = jest.fn(() => new Promise<string | null>(() => undefined));
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: WORKSPACES,
    });

    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });

    expect(result.current.isSelectionReady).toBe(false);
  });

  it('treats a failed read as nothing saved, so the first business is shown', async () => {
    const { storage } = createMemoryStorage();
    storage.read = jest.fn(async () => {
      throw new Error('keychain locked');
    });
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: WORKSPACES,
    });

    const { result } = await renderHook(() => useWorkspaceContext(), { wrapper });

    await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
    expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
  });

  it('refuses to be read outside the provider', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(renderHook(() => useWorkspaceContext())).rejects.toThrow(
      'useWorkspaceContext must be used inside WorkspaceProvider.'
    );
    jest.mocked(console.error).mockRestore();
  });
});
