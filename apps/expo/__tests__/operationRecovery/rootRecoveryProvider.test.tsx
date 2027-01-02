import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  WorkspaceRole,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { createFakeConnection } from '../utils/connectionFixture';
import { createMemoryStorage, createTestQueryClient } from '../utils/shellTestProviders';

const mockSession = {
  data: {
    user: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', emailVerified: true },
    session: { id: 'session', userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
  },
  isPending: false,
  isRefetching: false,
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));

it('uses actual committed root and workspace providers, retiring captured callback and opening on selection ABA, same-permission member replacement and unmount', async () => {
  const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const sessionId = 'session';
  const capability: WorkspaceWriteCapabilities = {
    workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    memberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    permissions: ['orders.create'],
    currency: 'INR',
    canCreateOrder: true,
    canCreateProduct: false,
    canAdjustStock: false,
  };
  const workspace: WorkspaceListItem = {
    id: capability.workspaceId,
    name: 'Synthetic A',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.OWNER,
    permissions: capability.permissions,
  };
  const other = { ...workspace, name: 'Synthetic B', id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
  const connection = createFakeConnection();
  const root = createRootSessionAuthority({
    get: () => mockSession,
    listen: () => () => undefined,
  });
  const proof = root.getSnapshot();
  const isCurrent = (candidate: typeof proof | undefined) => root.getSnapshot() === candidate;
  let serverCapability = capability;
  const client = createApiClient('https://example.invalid', {
    fetch: async (url) => {
      if (!String(url).includes('/write-capabilities'))
        throw new Error('Unmapped synthetic request');
      return Response.json(serverCapability);
    },
  });
  const { storage } = createMemoryStorage();
  const workspaces = [workspace, other];
  const queryClient = createTestQueryClient();
  const Wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>
        <RootSessionDispatchProvider proof={proof} isCurrent={isCurrent}>
          <WorkspaceSelectionHostProvider client={client} sessionId={sessionId} isSettled>
            <WorkspaceProvider userId={userId} workspaces={workspaces} storage={storage}>
              {children}
            </WorkspaceProvider>
          </WorkspaceSelectionHostProvider>
        </RootSessionDispatchProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(
    () => ({
      capture: useRootRecoveryCapture(),
      context: useWorkspaceContext(),
      controller: useWorkspaceWriteCapabilities({
        enabled: true,
        visitId: 'synthetic-visit',
        connection: connection.proof,
      }),
    }),
    { wrapper: Wrapper }
  );
  const input = () => {
    const { controller } = rendered.result.current;
    if (!controller.capability) throw new Error('No current proof');
    return {
      kind: 'manual_order_create' as const,
      connection: connection.proof,
      capability: controller.capability,
      isCapabilityCurrent: controller.isCurrent,
      isOpeningCurrent: () => true,
      isStagedCurrent: () => true,
    };
  };
  await waitFor(() => expect(rendered.result.current.capture(input())).not.toBeNull());
  const open = rendered.result.current.capture(input())!;
  const retained = rendered.result.current.capture;
  await act(async () => {
    rendered.result.current.context.selectWorkspace(other.id);
    expect(open.isCurrent()).toBe(false);
    rendered.result.current.context.selectWorkspace(workspace.id);
  });
  await waitFor(() => expect(rendered.result.current.capture(input())).not.toBeNull());
  const next = rendered.result.current.capture(input())!;
  expect(open.isCurrent()).toBe(false);
  expect(next.isCurrent()).toBe(true);
  const retainedInput = input();
  await act(async () => {
    serverCapability = { ...capability, memberId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' };
    expect(await rendered.result.current.controller.refresh()).toBeNull();
  });
  expect(next.isCurrent()).toBe(false);
  expect(retained(retainedInput)).toBeNull();
  await rendered.unmount();
  expect(next.isCurrent()).toBe(false);
  expect(retained(retainedInput)).toBeNull();
  queryClient.clear();
});
