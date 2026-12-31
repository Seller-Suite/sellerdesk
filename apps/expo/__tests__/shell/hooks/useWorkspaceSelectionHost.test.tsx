import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import { useEffect } from 'react';

import { useWorkspaceSelection } from '../../../src/shell/hooks/useWorkspaceSelection';
import type { WorkspaceSelectionStorage } from '../../../src/shell/types';
import { buildSelectedWorkspaceStorageKey } from '../../../src/shell/utils';
import { WorkspaceSelectionHostProvider } from '../../../src/shell/workspaceSelectionHost';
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
const CLIENT = {};

type Selection = ReturnType<typeof useWorkspaceSelection>;

// Holds what the hook returned after the latest commit, so a test can keep a selection callback and call it much later.
const probe: { current?: Selection } = {};

type HarnessProps = {
  userId: string | undefined;
  sessionId: string | undefined;
  client?: object;
  storage: WorkspaceSelectionStorage;
  queryClient: QueryClient;
};

// Runs the hook the way the stack does: under the host binding of the current session and client.
function SelectionUnderHost({ userId, storage }: Pick<HarnessProps, 'userId' | 'storage'>) {
  const value = useWorkspaceSelection({ userId, workspaces: BOTH, storage });
  useEffect(() => {
    probe.current = value;
  }, [value]);
  return null;
}

// The host binding, the query client and the hook, for the sign-in the test describes.
function Harness({ userId, sessionId, client = CLIENT, storage, queryClient }: HarnessProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <WorkspaceSelectionHostProvider client={client} sessionId={sessionId}>
        <SelectionUnderHost storage={storage} userId={userId} />
      </WorkspaceSelectionHostProvider>
    </QueryClientProvider>
  );
}

// Storage whose every read is held open until the test answers it, with writes recorded in memory.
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

// Mounts the harness signed in as the seller with the first session, and waits until the selection is ready.
async function mountReady(
  storage: WorkspaceSelectionStorage,
  queryClient = createTestQueryClient()
) {
  const view = await render(
    <Harness
      queryClient={queryClient}
      sessionId="session-1"
      storage={storage}
      userId={SELLER_USER_ID}
    />
  );
  await waitFor(() => expect(probe.current?.isSelectionReady).toBe(true));
  return { view, queryClient };
}

describe('useWorkspaceSelection under a host binding', () => {
  beforeEach(() => {
    probe.current = undefined;
  });

  describe('same-user session or client replacement', () => {
    it('refuses a selection callback kept from the replaced session, with zero writes', async () => {
      const { storage, values } = createMemoryStorage({ [SELLER_KEY]: ACME_WORKSPACE.id });
      const { view, queryClient } = await mountReady(storage);
      const callbackFromFirstSession = probe.current?.selectWorkspace;

      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-2"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await waitFor(() => expect(probe.current?.isSelectionReady).toBe(true));
      await act(async () => callbackFromFirstSession?.(GLOBEX_WORKSPACE.id));

      expect(probe.current?.selectedWorkspace).toEqual(ACME_WORKSPACE);
      expect(storage.write).not.toHaveBeenCalled();
      expect(values.get(SELLER_KEY)).toBe(ACME_WORKSPACE.id);
    });

    it('refuses a selection callback kept from the replaced api client, with zero writes', async () => {
      const { storage } = createMemoryStorage();
      const { view, queryClient } = await mountReady(storage);
      const callbackFromFirstClient = probe.current?.selectWorkspace;

      await view.rerender(
        <Harness
          client={{}}
          queryClient={queryClient}
          sessionId="session-1"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await waitFor(() => expect(probe.current?.isSelectionReady).toBe(true));
      await act(async () => callbackFromFirstClient?.(GLOBEX_WORKSPACE.id));

      expect(storage.write).not.toHaveBeenCalled();
    });

    it('lets the callback of the current session choose and save, after a replacement', async () => {
      const { storage, values } = createMemoryStorage();
      const { view, queryClient } = await mountReady(storage);

      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-2"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await waitFor(() => expect(probe.current?.isSelectionReady).toBe(true));
      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));

      expect(probe.current?.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));
    });

    it('drops a late read of the replaced session and keeps the new session’s read', async () => {
      const { storage, reads } = createHeldReadStorage();
      const queryClient = createTestQueryClient();
      const view = await render(
        <Harness
          queryClient={queryClient}
          sessionId="session-1"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-2"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      expect(reads).toHaveLength(2);
      expect(probe.current?.isSelectionReady).toBe(false);
      expect(probe.current?.selectedWorkspace).toBeUndefined();

      await act(async () => reads[1]?.resolve(GLOBEX_WORKSPACE.id));
      await waitFor(() => expect(probe.current?.isSelectionReady).toBe(true));
      await act(async () => reads[0]?.resolve(ACME_WORKSPACE.id));

      expect(probe.current?.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
    });
  });

  describe('unmount', () => {
    it('refuses a retained callback after the screen unmounts, with zero writes', async () => {
      const { storage } = createMemoryStorage();
      const { view } = await mountReady(storage);
      const retainedCallback = probe.current?.selectWorkspace;

      await view.unmount();
      await act(async () => retainedCallback?.(GLOBEX_WORKSPACE.id));

      expect(storage.write).not.toHaveBeenCalled();
    });

    it('keeps a queued save away from storage when the screen unmounts while it waits', async () => {
      const heldWrite = createDeferred<void>();
      const landed: string[] = [];
      const storage: WorkspaceSelectionStorage = {
        read: async () => null,
        write: jest.fn(async (_storageKey, workspaceId) => {
          if (workspaceId === GLOBEX_WORKSPACE.id) await heldWrite.promise;
          landed.push(workspaceId);
        }),
      };
      const { view } = await mountReady(storage);

      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));
      await act(async () => probe.current?.selectWorkspace(ACME_WORKSPACE.id));
      await view.unmount();
      await act(async () => heldWrite.resolve());

      // The save already under way cannot be taken back; the one still waiting never starts.
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(landed).toEqual([GLOBEX_WORKSPACE.id]);
    });

    it('works again for a fresh mount of the same user and session', async () => {
      const { storage, values } = createMemoryStorage();
      const first = await mountReady(storage);
      await first.view.unmount();

      await mountReady(storage);
      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));

      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));
    });
  });

  describe('queued saves and replacement', () => {
    it('skips a queued save of the replaced session when its turn comes, and keeps the one under way', async () => {
      const heldWrite = createDeferred<void>();
      const landed: string[] = [];
      const storage: WorkspaceSelectionStorage = {
        read: async () => null,
        write: jest.fn(async (_storageKey, workspaceId) => {
          if (workspaceId === GLOBEX_WORKSPACE.id) await heldWrite.promise;
          landed.push(workspaceId);
        }),
      };
      const { view, queryClient } = await mountReady(storage);

      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));
      await act(async () => probe.current?.selectWorkspace(ACME_WORKSPACE.id));
      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-2"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await act(async () => heldWrite.resolve());

      expect(landed).toEqual([GLOBEX_WORKSPACE.id]);
    });

    it('keeps last-write ordering within one session', async () => {
      const heldWrite = createDeferred<void>();
      const landed: string[] = [];
      const storage: WorkspaceSelectionStorage = {
        read: async () => null,
        write: jest.fn(async (_storageKey, workspaceId) => {
          if (workspaceId === GLOBEX_WORKSPACE.id) await heldWrite.promise;
          landed.push(workspaceId);
        }),
      };
      await mountReady(storage);

      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));
      await act(async () => probe.current?.selectWorkspace(ACME_WORKSPACE.id));
      await act(async () => heldWrite.resolve());

      await waitFor(() => expect(landed).toEqual([GLOBEX_WORKSPACE.id, ACME_WORKSPACE.id]));
    });
  });

  describe('A, B, A across sessions', () => {
    it('refuses the first session’s callback after the same user returns on a new session, and the fresh one works', async () => {
      const { storage, values } = createMemoryStorage({
        [SELLER_KEY]: ACME_WORKSPACE.id,
        [OTHER_KEY]: GLOBEX_WORKSPACE.id,
      });
      const { view, queryClient } = await mountReady(storage);
      const callbackFromFirstSignIn = probe.current?.selectWorkspace;

      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-b"
          storage={storage}
          userId={OTHER_USER_ID}
        />
      );
      await waitFor(() => expect(probe.current?.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-3"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await waitFor(() => expect(probe.current?.selectedWorkspace).toEqual(ACME_WORKSPACE));
      await act(async () => callbackFromFirstSignIn?.(GLOBEX_WORKSPACE.id));
      expect(storage.write).not.toHaveBeenCalled();

      await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));

      expect(probe.current?.selectedWorkspace).toEqual(GLOBEX_WORKSPACE);
      await waitFor(() => expect(values.get(SELLER_KEY)).toBe(GLOBEX_WORKSPACE.id));
      expect(values.get(OTHER_KEY)).toBe(GLOBEX_WORKSPACE.id);
    });

    it('refuses a callback kept from a signed-in session after sign-out', async () => {
      const { storage } = createMemoryStorage();
      const { view, queryClient } = await mountReady(storage);
      const callbackFromSession = probe.current?.selectWorkspace;

      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId={undefined}
          storage={storage}
          userId={undefined}
        />
      );
      await act(async () => callbackFromSession?.(GLOBEX_WORKSPACE.id));

      expect(probe.current?.selectedWorkspace).toBeUndefined();
      expect(storage.write).not.toHaveBeenCalled();
    });
  });

  describe('a session that is not coherent', () => {
    it('stays closed for a signed-in user without a session id, reads nothing, and refuses a choice', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const queryClient = createTestQueryClient();

      await render(
        <Harness
          queryClient={queryClient}
          sessionId={undefined}
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );
      await act(async () => probe.current?.selectWorkspace(ACME_WORKSPACE.id));

      expect(probe.current?.isSelectionReady).toBe(false);
      expect(probe.current?.selectedWorkspace).toBeUndefined();
      expect(storage.read).not.toHaveBeenCalled();
      expect(storage.write).not.toHaveBeenCalled();
    });

    it('opens once the session becomes coherent, with the saved business', async () => {
      const { storage } = createMemoryStorage({ [SELLER_KEY]: GLOBEX_WORKSPACE.id });
      const queryClient = createTestQueryClient();
      const view = await render(
        <Harness
          queryClient={queryClient}
          sessionId={undefined}
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );

      await view.rerender(
        <Harness
          queryClient={queryClient}
          sessionId="session-1"
          storage={storage}
          userId={SELLER_USER_ID}
        />
      );

      await waitFor(() => expect(probe.current?.selectedWorkspace).toEqual(GLOBEX_WORKSPACE));
    });
  });

  it('keeps the old storage key and the raw business id', async () => {
    const { storage } = createMemoryStorage();
    await mountReady(storage);

    await act(async () => probe.current?.selectWorkspace(GLOBEX_WORKSPACE.id));

    await waitFor(() =>
      expect(storage.write).toHaveBeenCalledWith(
        'sellerdesk.selectedWorkspace.v1.user_2d_seller_2d_1',
        GLOBEX_WORKSPACE.id
      )
    );
  });
});
