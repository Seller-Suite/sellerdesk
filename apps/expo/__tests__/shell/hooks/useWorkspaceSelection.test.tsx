import type { WorkspaceListItem } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { NO_WORKSPACES } from '../../../src/shell/constants';
import { useWorkspaceSelection } from '../../../src/shell/hooks/useWorkspaceSelection';
import type { WorkspaceSelectionStorage } from '../../../src/shell/types';
import { buildSelectedWorkspaceStorageKey } from '../../../src/shell/utils';
import { createDeferred, type Deferred } from '../../utils/deferredPromise';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  OTHER_USER_ID,
  SELLER_USER_ID,
} from '../../utils/shellTestProviders';

const SELLER_KEY = buildSelectedWorkspaceStorageKey(SELLER_USER_ID);
const OTHER_KEY = buildSelectedWorkspaceStorageKey(OTHER_USER_ID);
const BOTH = [ACME_WORKSPACE, GLOBEX_WORKSPACE];

type HookProps = {
  userId: string | undefined;
  workspaces: readonly WorkspaceListItem[];
};

// Renders the hook under a query client, so a test can change the signed-in user or the business list with rerender.
async function renderSelection(
  storage: WorkspaceSelectionStorage,
  initialProps: HookProps,
  queryClient: QueryClient = createTestQueryClient()
) {
  function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  const view = await renderHook(
    (props: HookProps) => useWorkspaceSelection({ ...props, storage }),
    { initialProps, wrapper: Wrapper }
  );
  return { ...view, queryClient };
}

// Storage whose every read is held open until the test answers it, keyed by call order, with writes recorded in memory.
function createHeldReadStorage() {
  const reads: Deferred<string | null>[] = [];
  const values = new Map<string, string>();
  const storage: WorkspaceSelectionStorage = {
    read: jest.fn(() => {
      const held = createDeferred<string | null>();
      reads.push(held);
      return held.promise;
    }),
    write: jest.fn(async (storageKey: string, workspaceId: string) => {
      values.set(storageKey, workspaceId);
    }),
  };
  return { storage, reads, values };
}

describe('useWorkspaceSelection', () => {
  describe('signed-in generation', () => {
    it('refuses a selection callback kept from an earlier sign-in of the same user (A, B, A)', async () => {
      const { storage, values } = createMemoryStorage({
        [SELLER_KEY]: ACME_WORKSPACE.id,
        [OTHER_KEY]: GLOBEX_WORKSPACE.id,
      });
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
      const callbackFromFirstSignIn = result.current.selectWorkspace;

      await rerender({ userId: OTHER_USER_ID, workspaces: BOTH });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE));
      await act(async () => callbackFromFirstSignIn(GLOBEX_WORKSPACE.id));

      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
      expect(values.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id);
      expect(storage.write).not.toHaveBeenCalled();
    });

    it('refuses a selection callback kept from a signed-in user after sign-out', async () => {
      const { storage } = createMemoryStorage();
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
      const callbackFromSession = result.current.selectWorkspace;

      await rerender({ userId: undefined, workspaces: [] });
      await act(async () => callbackFromSession(GLOBEX_WORKSPACE.id));

      expect(result.current.selectedWorkspace).toBeUndefined();
      expect(storage.write).not.toHaveBeenCalled();
    });

    it('drops a late read from an earlier sign-in of the same user, and keeps the newer sign-in read', async () => {
      const { storage, reads } = createHeldReadStorage();
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await rerender({ userId: OTHER_USER_ID, workspaces: BOTH });
      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });
      expect(reads).toHaveLength(3);

      await act(async () => reads[2]?.resolve(GLOBEX_WORKSPACE.id));
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
      await act(async () => reads[0]?.resolve(ACME_WORKSPACE.id));

      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
    });

    it('does not show the previous user’s business while the new user’s saved id is unread', async () => {
      const { storage, reads } = createHeldReadStorage();
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await act(async () => reads[0]?.resolve(GLOBEX_WORKSPACE.id));
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));

      await rerender({ userId: OTHER_USER_ID, workspaces: BOTH });

      expect(result.current.isSelectionReady).toBe(false);
      expect(result.current.selectedWorkspace).toBeUndefined();
    });
  });

  describe('fail closed', () => {
    it('shows no business while the saved id is still being read', async () => {
      const { storage } = createHeldReadStorage();

      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });

      expect(result.current.isSelectionReady).toBe(false);
      expect(result.current.selectedWorkspace).toBeUndefined();
    });

    it('shows no business and refuses a choice when nobody is signed in', async () => {
      const { storage } = createMemoryStorage();
      const { result } = await renderSelection(storage, { userId: undefined, workspaces: BOTH });

      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));

      expect(result.current.isSelectionReady).toBe(true);
      expect(result.current.selectedWorkspace).toBeUndefined();
      expect(storage.read).not.toHaveBeenCalled();
      expect(storage.write).not.toHaveBeenCalled();
    });

    it('refuses an empty business id and keeps the current business', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      await act(async () => result.current.selectWorkspace(''));

      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      expect(storage.write).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty string', ''],
      ['a value that is not text', 42],
    ])(
      'treats %s as a saved id that is not there, and shows the first business',
      async (_label, stored) => {
        const { storage } = createMemoryStorage();
        storage.read = jest.fn(async () => stored as unknown as string);
        const { result } = await renderSelection(storage, {
          userId: SELLER_USER_ID,
          workspaces: BOTH,
        });

        await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

        expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
      }
    );

    it('never saves a fallback, so the saved choice is not overwritten by a business that merely came first', async () => {
      const { storage, values } = createMemoryStorage({
        [SELLER_KEY]: 'workspace-that-was-removed',
      });
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });

      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
      expect(storage.write).not.toHaveBeenCalled();
      expect(values.get(SELLER_KEY)).toBe('workspace-that-was-removed');
    });
  });

  describe('late reads and writes', () => {
    it('lets a choice made while the saved id is unread win, and ignores the read that answers later', async () => {
      const { storage, reads, values } = createHeldReadStorage();
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });

      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));
      await act(async () => reads[0]?.resolve(ACME_WORKSPACE.id));

      expect(result.current.isSelectionReady).toBe(true);
      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));
    });

    it('keeps the last choice saved when an earlier save is slow, in memory and in storage', async () => {
      const firstWrite = createDeferred<void>();
      const values = new Map<string, string>();
      const storage: WorkspaceSelectionStorage = {
        read: async () => null,
        write: jest.fn(async (storageKey, workspaceId) => {
          if (workspaceId === GLOBEX_WORKSPACE.id) await firstWrite.promise;
          values.set(storageKey, workspaceId);
        }),
      };
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));
      await act(async () => result.current.selectWorkspace(ACME_WORKSPACE.id));
      await act(async () => firstWrite.resolve());

      await waitFor(() => expect(storage.write).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id));
      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
    });

    it('lets a new sign-in read the choice that an earlier sign-in of the same user was still saving', async () => {
      const slowWrite = createDeferred<void>();
      const values = new Map<string, string>();
      const storage: WorkspaceSelectionStorage = {
        read: jest.fn(async (storageKey) => values.get(storageKey) ?? null),
        write: jest.fn(async (storageKey, workspaceId) => {
          await slowWrite.promise;
          values.set(storageKey, workspaceId);
        }),
      };
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));
      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));

      await rerender({ userId: OTHER_USER_ID, workspaces: BOTH });
      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });
      await act(async () => slowWrite.resolve());

      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
    });

    it('survives a failed save: the choice still applies in this session', async () => {
      const { storage } = createMemoryStorage();
      storage.write = jest.fn(async () => {
        throw new Error('keychain full');
      });
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));

      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      expect(storage.write).toHaveBeenCalledWith(SELLER_KEY, GLOBEX_WORKSPACE.id);
    });
  });

  describe('active membership', () => {
    it('falls back when the selected business leaves the list, and does not return to it by itself', async () => {
      const { storage, values } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));

      await rerender({ userId: SELLER_USER_ID, workspaces: [ACME_WORKSPACE] });
      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);

      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });
      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
      // The saved value is not rewritten by the revocation, so an older build keeps reading what it always read.
      expect(storage.write).not.toHaveBeenCalled();
      expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);
    });

    it('keeps the saved choice through an unavailable list (refused or reloading), and shows it again when the list returns', async () => {
      const { storage, values } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const { result, rerender, queryClient } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
      queryClient.setQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id], { unread: 5 });

      // The list hook answers with no data while a read is refused or reloading; the host passes the shared empty list.
      await rerender({ userId: SELLER_USER_ID, workspaces: NO_WORKSPACES });
      expect(result.current.selectedWorkspace).toBeUndefined();
      expect(queryClient.getQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id])).toBeUndefined();

      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });

      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      expect(storage.write).not.toHaveBeenCalled();
      expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id);
    });

    it('clears the cached queries of a business that was revoked', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const { result, rerender, queryClient } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: BOTH,
      });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
      queryClient.setQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id], { unread: 5 });

      await rerender({ userId: SELLER_USER_ID, workspaces: [ACME_WORKSPACE] });

      expect(queryClient.getQueryData(['inbox', 'counts', GLOBEX_WORKSPACE.id])).toBeUndefined();
    });

    it('shows no business and clears every business’s cached queries when the last membership is revoked', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: ACME_WORKSPACE.id });
      const { result, rerender, queryClient } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: [ACME_WORKSPACE],
      });
      await waitFor(() => expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE));
      queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 2 });
      queryClient.setQueryData(['workspaces', SELLER_USER_ID], [ACME_WORKSPACE]);

      await rerender({ userId: SELLER_USER_ID, workspaces: [] });

      expect(result.current.selectedWorkspace).toBeUndefined();
      expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toBeUndefined();
      expect(queryClient.getQueryData(['workspaces', SELLER_USER_ID])).toEqual([ACME_WORKSPACE]);
    });

    it('holds a business that is not listed yet (just created) and shows it once the list has it', async () => {
      const { storage, values } = createMemoryStorage();
      const { result, rerender } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: [ACME_WORKSPACE],
      });
      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      await act(async () => result.current.selectWorkspace(GLOBEX_WORKSPACE.id));
      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));

      await rerender({ userId: SELLER_USER_ID, workspaces: BOTH });

      expect(result.current.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
    });

    it('never shows a saved business that is not in the list, even when it is the only saved one', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const { result } = await renderSelection(storage, {
        userId: SELLER_USER_ID,
        workspaces: [ACME_WORKSPACE],
      });

      await waitFor(() => expect(result.current.isSelectionReady).toBe(true));

      expect(result.current.selectedWorkspace).toEqual(ACME_WORKSPACE);
    });
  });
});
