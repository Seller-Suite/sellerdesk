import type { WorkspaceListItem } from '@repo/contracts';
import { WorkspaceRole } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';

import { WorkspaceProvider } from '../../src/shell/workspaceContext';
import type { WorkspaceSelectionStorage } from '../../src/shell/types';

// Fixture businesses; the ids are fixed UUIDs so storage keys and query keys are stable across tests.
export const ACME_WORKSPACE: WorkspaceListItem = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
export const GLOBEX_WORKSPACE: WorkspaceListItem = {
  id: '8d2e4f6a-1b3c-4d5e-8f70-9a0b1c2d3e4f',
  name: 'Globex',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.ADMIN,
  permissions: ['inbox.read'],
};

// The signed-in person used by the shell tests; a second person is used to prove that selections never cross users.
export const SELLER_USER_ID = 'user-seller-1';
export const OTHER_USER_ID = 'user-other-2';

// Creates a query client with no retries, and keeps unobserved entries so a test can read what it seeded or what a switch removed.
export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
}

// In-memory selection storage that records every read and write, so tests can inspect what was saved and under which key.
export function createMemoryStorage(initialValues: Record<string, string> = {}) {
  const values = new Map(Object.entries(initialValues));
  const storage: WorkspaceSelectionStorage = {
    read: jest.fn(async (storageKey: string) => values.get(storageKey) ?? null),
    write: jest.fn(async (storageKey: string, workspaceId: string) => {
      values.set(storageKey, workspaceId);
    }),
  };
  return { storage, values };
}

export type ShellTestWrapperOptions = {
  queryClient: QueryClient;
  storage: WorkspaceSelectionStorage;
  workspaces: readonly WorkspaceListItem[];
  userId?: string;
};

// Builds a render wrapper with the query client and the workspace provider, the same pair the stack gives the shell.
export function createShellTestWrapper({
  queryClient,
  storage,
  workspaces,
  userId = SELLER_USER_ID,
}: ShellTestWrapperOptions) {
  return function ShellTestWrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider storage={storage} userId={userId} workspaces={workspaces}>
          {children}
        </WorkspaceProvider>
      </QueryClientProvider>
    );
  };
}
