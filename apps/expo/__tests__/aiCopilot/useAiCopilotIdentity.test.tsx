import { createApiClient } from '@repo/api-client';
import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import type { AiCopilotActorProof, AiCopilotConnectionProof } from '@/aiCopilot/types';
import { useAiCopilotIdentity } from '@/aiCopilot/useAiCopilotIdentity';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const MEMBER_ID = 'e1111111-1111-4111-8111-111111111111';
const PERMISSIONS = ['inbox.read', 'inbox.reply', 'products.read'];
const mockClient = createApiClient('http://api.test', { fetch: jest.fn() });
const mockSession = {
  data: { user: { id: 'test-user' }, session: { id: 'test-session', userId: 'test-user' } },
  isPending: false,
  isRefetching: false,
  error: null,
};

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: WORKSPACE_ID, permissions: PERMISSIONS },
    isSelectionReady: true,
  }),
}));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockClient,
}));

const capability = workspaceWriteCapabilitiesSchema.parse({
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  currency: 'INR',
  permissions: PERMISSIONS,
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: false,
});
const actorProof: AiCopilotActorProof = { capability, isCurrent: (proof) => proof === capability };

/** An independent connection source with its own epoch. */
function createSource(initialEpoch: number | null) {
  let epoch = initialEpoch;
  const listeners = new Set<() => void>();
  const source: AiCopilotConnectionProof = {
    getSnapshot: () => epoch,
    subscribe: (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  return {
    source,
    /** Publishes a new epoch (or null) from this source only. */
    async publish(next: number | null) {
      await act(async () => {
        epoch = next;
        listeners.forEach((notify) => notify());
      });
    },
  };
}

const queryClient = new QueryClient();
function Wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** Renders the hook with a swappable connection source. */
async function renderIdentity(initial?: AiCopilotConnectionProof) {
  return renderHook(
    ({ connection }: { connection?: AiCopilotConnectionProof }) =>
      useAiCopilotIdentity(CONVERSATION_ID, actorProof, connection),
    { wrapper: Wrapper, initialProps: { connection: initial } }
  );
}

describe('useAiCopilotIdentity connection source registration', () => {
  it('refuses a predicate kept from a replaced source at the same epoch, even if the new source then goes offline', async () => {
    const a = createSource(1);
    const b = createSource(1);
    const view = await renderIdentity(a.source);
    const oldCheck = view.result.current.isProofCurrent;
    const oldKey = view.result.current.connectionKey;
    expect(oldCheck()).toBe(true);
    await view.rerender({ connection: b.source });
    const newCheck = view.result.current.isProofCurrent;
    expect(view.result.current.connectionKey).not.toBe(oldKey);
    expect(oldCheck()).toBe(false);
    expect(newCheck()).toBe(true);
    await b.publish(null);
    expect(oldCheck()).toBe(false);
    expect(view.result.current.isProofCurrent()).toBe(false);
    await b.publish(1);
    expect(oldCheck()).toBe(false);
  });

  it('the replaced source reporting anything no longer changes the new identity', async () => {
    const a = createSource(1);
    const b = createSource(1);
    const view = await renderIdentity(a.source);
    await view.rerender({ connection: b.source });
    const key = view.result.current.connectionKey;
    await a.publish(null);
    await a.publish(3);
    expect(view.result.current.connectionKey).toBe(key);
    expect(view.result.current.isProofCurrent()).toBe(true);
  });

  it('refuses a predicate kept across removal and re-adding the same source at the same epoch', async () => {
    const a = createSource(1);
    const view = await renderIdentity(a.source);
    const oldCheck = view.result.current.isProofCurrent;
    const oldKey = view.result.current.connectionKey;
    await view.rerender({ connection: undefined });
    expect(oldCheck()).toBe(false);
    await view.rerender({ connection: a.source });
    expect(view.result.current.connectionKey).not.toBe(oldKey);
    expect(oldCheck()).toBe(false);
    expect(view.result.current.isProofCurrent()).toBe(true);
  });

  it('refuses a retained predicate after unmount', async () => {
    const a = createSource(1);
    const view = await renderIdentity(a.source);
    const check = view.result.current.isProofCurrent;
    expect(check()).toBe(true);
    await view.unmount();
    expect(check()).toBe(false);
  });
});
