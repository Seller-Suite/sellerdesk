import { useApiClient } from '@repo/api-client';
import { orderCurrencySchema, type WorkspaceWriteCapabilities } from '@repo/contracts';
import { Text } from '@repo/ui';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { createProductSubmission } from '../createProductSubmission/createProductSubmission';
import type { SubmissionContext } from '../createProductSubmission/types';
import {
  CreateProductScreen,
  type ProductScreenContext,
  type ProductWriteProof,
} from './createProductScreen';

type Props = {
  /** Keep the owner above form opens. Replace only after external reconciliation. */
  owner: ReturnType<typeof createProductSubmission>;
  openId: string | null;
};
type Read = ReturnType<typeof useWorkspaceWriteCapabilities>;
type Scope = Omit<SubmissionContext, 'active' | 'writeEnabled'>;

/** Bind a single mounted visit to the actual selected workspace and active session. No route is registered. */
export function CreateProductHost({ owner, openId }: Props) {
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  const enabled = Boolean(
    openId?.trim() && selectedWorkspace?.permissions.includes('products.write')
  );
  const read = useWorkspaceWriteCapabilities({ enabled, visitId: openId ?? '' });
  if (!openId) return null;
  if (
    !enabled ||
    !selectedWorkspace ||
    !isSelectionReady ||
    !userId ||
    !sessionId ||
    session.data?.session.userId !== userId ||
    session.isPending ||
    session.isRefetching ||
    session.error
  )
    return <Unavailable />;
  const { id: workspaceId, permissions } = selectedWorkspace;
  const identity = JSON.stringify([
    userId,
    sessionId,
    workspaceId,
    openId,
    [...permissions].sort(),
  ]);
  return (
    <Visit
      key={identity}
      owner={owner}
      read={read}
      scope={{ client, openId, userId, sessionId, workspaceId, permissions }}
    />
  );
}

/** No editor, retries or product details while the server cannot establish access. */
function Unavailable() {
  return <Text accessibilityRole="alert">Product creation is unavailable for this workspace.</Text>;
}

/** Keep the disabled form mounted only during its own explicit preflight, never a background refresh. */
function Visit({ scope, owner, read }: { scope: Scope; owner: Props['owner']; read: Read }) {
  const [checking, setChecking] = useState<{
    client: Scope['client'];
    proof: WorkspaceWriteCapabilities;
  } | null>(null);
  const proof =
    read.capability ??
    (read.isPending && checking?.client === scope.client ? checking.proof : null);
  if (read.error) return <Unavailable />;
  if (!proof) return read.isPending ? <Text>Checking product access…</Text> : <Unavailable />;
  if (
    !proof.canCreateProduct ||
    proof.workspaceId !== scope.workspaceId ||
    !orderCurrencySchema.safeParse(proof.currency).success
  )
    return <Unavailable />;
  return (
    <Editor
      key={JSON.stringify([proof.memberId, proof.currency])}
      scope={scope}
      owner={owner}
      read={read}
      proof={proof}
      setChecking={setChecking}
    />
  );
}

/** Preserve raw proof identity for the hook's synchronous check on every press. */
function Editor({
  scope,
  owner,
  read,
  proof,
  setChecking,
}: {
  scope: Scope;
  owner: Props['owner'];
  read: Read;
  proof: WorkspaceWriteCapabilities;
  setChecking: (
    value: { client: Scope['client']; proof: WorkspaceWriteCapabilities } | null
  ) => void;
}) {
  const [context] = useState<ProductScreenContext>(() => {
    const seen = new WeakSet([proof]);
    const originals = new WeakMap<ProductWriteProof, WorkspaceWriteCapabilities>();
    // Bind server-owned membership and currency to this one authenticated editor generation.
    function bind(value: WorkspaceWriteCapabilities): ProductWriteProof {
      const result = {
        ...scope,
        active: true,
        writeEnabled: value.canCreateProduct,
        canCreateProduct: value.canCreateProduct,
        workspaceId: value.workspaceId,
        permissions: value.permissions,
        memberId: value.memberId,
        currency: value.currency,
      };
      originals.set(result, value);
      return result;
    }
    const initial = bind(proof);
    return {
      ...initial,
      verifier: {
        initial,
        async refresh() {
          setChecking({ client: scope.client, proof });
          try {
            const fresh = await read.refresh();
            if (!fresh || seen.has(fresh)) return null;
            seen.add(fresh);
            return bind(fresh);
          } finally {
            setChecking(null);
          }
        },
        isCurrent: (candidate) => read.isCurrent(originals.get(candidate) ?? null),
      },
    };
  });
  if (context.client !== scope.client) return <Unavailable />;
  return <CreateProductScreen owner={owner} context={context} />;
}
