import { useApiClient } from '@repo/api-client';
import { orderCurrencySchema, type WorkspaceWriteCapabilities } from '@repo/contracts';
import { Text } from '@repo/ui';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
} from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { createSettingsLandingConnection } from '@/settings/settingsLanding/settingsLandingHost';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { RecoverableProductOwner } from '../createProductRecovery/createRecoverableProductSubmission';
import type { createProductSubmission } from '../createProductSubmission/createProductSubmission';
import type { SubmissionContext } from '../createProductSubmission/types';
import { RecoverableCreateProductScreen } from './recoverableCreateProductScreen';
import {
  CreateProductScreen,
  type ProductScreenContext,
  type ProductWriteProof,
} from './createProductScreen';

type LegacyOwner = ReturnType<typeof createProductSubmission>;
type Props = {
  /** Keep the owner above form opens. The recoverable owner retains only an encrypted pair across restarts. */
  owner: LegacyOwner | RecoverableProductOwner;
  openId: string | null;
  /** Actual route must synchronously retire its particular opening when Back is pressed. */
  isOpeningCurrent?: () => boolean;
  subscribeOpening?: (notify: () => void) => () => void;
  /** Explicit staged host may supply one already-focused positive native source. */
  connectionSource?: ReturnType<typeof createSettingsLandingConnection>;
  /** Explicit staged recovery access; never grants new writes when capability is false. */
  allowRecoveryOnly?: boolean;
  isNewWriteAvailable?: () => boolean;
  refreshFresh?: (
    prior: WorkspaceWriteCapabilities,
    refresh: () => Promise<WorkspaceWriteCapabilities | null>,
    isCurrent: (proof: WorkspaceWriteCapabilities) => boolean,
    purpose: 'dispatch' | 'resolve'
  ) => Promise<WorkspaceWriteCapabilities | null>;
};
type Read = ReturnType<typeof useWorkspaceWriteCapabilities>;
type Scope = Omit<SubmissionContext, 'active' | 'writeEnabled'>;
const unavailable = () => null;
const noSubscription = () => () => undefined;

/** Bind a single mounted visit to the actual selected workspace and active session. No route is registered. */
export function CreateProductHost({
  owner,
  openId,
  isOpeningCurrent,
  subscribeOpening,
  connectionSource,
  allowRecoveryOnly = false,
  isNewWriteAvailable,
  refreshFresh,
}: Props) {
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const [fallbackSource] = useState(createSettingsLandingConnection);
  const source = connectionSource ?? fallbackSource;
  const focus = useSyncExternalStore(source.connection.subscribe, source.getFocus, unavailable);
  useFocusEffect(
    useCallback(() => {
      // The injected source belongs to its staged route wrapper, not this child.
      if (connectionSource) return;
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source, connectionSource])
  );
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  const authority = rootProof?.authority;
  const renderedRoot = Boolean(
    rootProof?.access?.canUseWorkspace &&
    authority?.kind === 'signed-in' &&
    authority.sessionId === sessionId &&
    authority.userId === userId &&
    session.data?.session?.userId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const rootReady = renderedRoot && root?.isCurrent(rootProof) === true;
  const [, recheckRoot] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (renderedRoot && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(rootProof) === true) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRoot, rootReady, root, rootProof]);
  const connection = useMemo(
    () => ({
      subscribe(notify: () => void) {
        const stopNetwork = source.connection.subscribe(notify);
        const stopOpening = subscribeOpening?.(notify);
        return () => {
          stopNetwork();
          stopOpening?.();
        };
      },
      getSnapshot: () =>
        root?.isCurrent(rootProof) === true && isOpeningCurrent?.() === true
          ? source.connection.getSnapshot()
          : null,
    }),
    [source, root, rootProof, isOpeningCurrent, subscribeOpening]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const current = () =>
    Boolean(
      isOpeningCurrent?.() === true &&
      rootReady &&
      root?.isCurrent(rootProof) === true &&
      focus !== null &&
      source.getFocus() === focus &&
      generation !== null &&
      connection.getSnapshot() === generation &&
      isSelectionReady &&
      receipt &&
      selectionProof?.getSnapshot() === receipt &&
      receipt.workspaceId === selectedWorkspace?.id &&
      receipt.permissionFingerprint === permissionFingerprint &&
      receipt.authority?.userId === userId &&
      receipt.authority?.sessionId === sessionId &&
      receipt.authority?.client === client
    );
  const recoverable = 'isSupported' in owner;
  const enabled = Boolean(
    openId?.trim() &&
    selectedWorkspace?.permissions.includes('products.write') &&
    (!recoverable || current())
  );
  const read = useWorkspaceWriteCapabilities({
    enabled,
    visitId: openId ?? '',
    connection: recoverable ? connection : undefined,
  });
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
    recoverable ? focus : null,
    recoverable ? generation : null,
  ]);
  return (
    <Visit
      key={identity}
      owner={owner}
      isOpeningCurrent={recoverable ? current : undefined}
      read={read}
      allowRecoveryOnly={allowRecoveryOnly && recoverable}
      isNewWriteAvailable={recoverable ? isNewWriteAvailable : undefined}
      refreshFresh={recoverable ? refreshFresh : undefined}
      scope={{ client, openId, userId, sessionId, workspaceId, permissions }}
    />
  );
}

/** No editor, retries or product details while the server cannot establish access. */
function Unavailable() {
  return <Text accessibilityRole="alert">Product creation is unavailable for this workspace.</Text>;
}

/** Keep the disabled form mounted only during its own explicit preflight, never a background refresh. */
function Visit({
  scope,
  owner,
  read,
  isOpeningCurrent,
  allowRecoveryOnly,
  isNewWriteAvailable,
  refreshFresh,
}: {
  scope: Scope;
  owner: Props['owner'];
  read: Read;
  allowRecoveryOnly: boolean;
  isNewWriteAvailable?: Props['isNewWriteAvailable'];
  refreshFresh?: Props['refreshFresh'];
  isOpeningCurrent?: () => boolean;
}) {
  const [checking, setChecking] = useState<{
    client: Scope['client'];
    proof: WorkspaceWriteCapabilities;
  } | null>(null);
  const proof =
    read.capability ??
    (read.isPending && checking?.client === scope.client ? checking.proof : null);
  if (read.error) return <Unavailable />;
  if (!proof) return read.isPending ? <Text>Checking product access…</Text> : <Unavailable />;
  const canCreate = proof.canCreateProduct && (isNewWriteAvailable?.() ?? true);
  if (
    (!canCreate && !allowRecoveryOnly) ||
    proof.workspaceId !== scope.workspaceId ||
    !orderCurrencySchema.safeParse(proof.currency).success
  )
    return <Unavailable />;
  return (
    <Editor
      key={JSON.stringify([proof.memberId, proof.currency, canCreate])}
      scope={scope}
      owner={owner}
      isOpeningCurrent={isOpeningCurrent}
      read={read}
      proof={proof}
      allowRecoveryOnly={allowRecoveryOnly}
      isNewWriteAvailable={isNewWriteAvailable}
      refreshFresh={refreshFresh}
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
  isOpeningCurrent,
  allowRecoveryOnly,
  isNewWriteAvailable,
  refreshFresh,
}: {
  scope: Scope;
  owner: Props['owner'];
  read: Read;
  proof: WorkspaceWriteCapabilities;
  allowRecoveryOnly: boolean;
  isNewWriteAvailable?: Props['isNewWriteAvailable'];
  refreshFresh?: Props['refreshFresh'];
  isOpeningCurrent?: () => boolean;
  setChecking: (
    value: { client: Scope['client']; proof: WorkspaceWriteCapabilities } | null
  ) => void;
}) {
  const [context] = useState<ProductScreenContext>(() => {
    const seen = new WeakSet([proof]);
    let lastProof = proof;
    const originals = new WeakMap<ProductWriteProof, WorkspaceWriteCapabilities>();
    // Bind server-owned membership and currency to this one authenticated editor generation.
    function bind(value: WorkspaceWriteCapabilities): ProductWriteProof {
      const canCreate = value.canCreateProduct && (isNewWriteAvailable?.() ?? true);
      const result = {
        ...scope,
        active: true,
        writeEnabled: canCreate,
        canCreateProduct: canCreate,
        recoveryOnly: allowRecoveryOnly && !canCreate,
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
        async refresh(purpose = 'dispatch') {
          if (
            (isOpeningCurrent && !isOpeningCurrent()) ||
            (purpose === 'dispatch' && isNewWriteAvailable?.() === false)
          )
            return null;
          setChecking({ client: scope.client, proof: lastProof });
          try {
            const fresh = refreshFresh
              ? await refreshFresh(lastProof, read.refresh, read.isCurrent, purpose)
              : await read.refresh();
            if (!fresh || seen.has(fresh) || (isOpeningCurrent && !isOpeningCurrent())) return null;
            seen.add(fresh);
            lastProof = fresh;
            return bind(fresh);
          } finally {
            setChecking(null);
          }
        },
        isCurrent: (candidate) =>
          (!isOpeningCurrent || isOpeningCurrent()) &&
          read.isCurrent(originals.get(candidate) ?? null),
      },
    };
  });
  if (context.client !== scope.client) return <Unavailable />;
  if ('isSupported' in owner)
    return <RecoverableCreateProductScreen owner={owner} context={context} />;
  return <CreateProductScreen owner={owner} context={context} />;
}
