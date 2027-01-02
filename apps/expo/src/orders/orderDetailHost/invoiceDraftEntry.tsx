import {
  ApiError,
  createActorBoundInvoiceDraftClient,
  InvoiceDraftAttemptRetiredError,
  readActorBoundInvoiceDraft,
  useApiClient,
  type InvoiceDraftReadAttempt,
} from '@repo/api-client';
import {
  actorBoundInvoiceDraftPathSchema,
  type InvoiceDraftOrder,
  type Permission,
} from '@repo/contracts';
import {
  InvoiceDraftHost,
  type DraftHostProof,
  type InvoiceDraftHostBinding,
  type OrderDetailReadProof,
} from '@repo/orders';
import { Button, Card, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { asRootSessionAtom } from '@/auth/rootSessionAuthority';
import { authClient } from '@/lib/authClient';
import { resolveApiUrl } from '@/lib/apiUrl';
import { captureRegisteredSessionRecheck } from '@/lib/sessionRecheck';
import { useSettingsReadConnection } from '@/settings/readAuthority';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { useMountedGate } from '../hooks';
import type { OrderDetailScope } from './types';

const noSubscribe = () => () => undefined;
const noSnapshot = () => null;
let proofEpoch = 0;

type FocusProof = ReturnType<typeof createFocusProof>;
type EntryAuthority = {
  client: ReturnType<typeof useApiClient>;
  userId: string;
  sessionId: string;
  workspaceId: string;
  orderId: string;
  expectedDirectoryMemberId?: string;
  permissions: readonly Permission[];
  connection: CapabilityConnectionProof;
  isCurrent: () => boolean;
  sameAuth: () => boolean;
  matchesDraft: (draft: InvoiceDraftOrder) => boolean;
  subscribe: (notify: () => void) => () => void;
};

/** Each actual route focus publishes a new receipt; blur immediately retires it. */
function createFocusProof() {
  let value: object | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: object | null) => {
    if (value === next) return;
    value = next;
    listeners.forEach((notify) => notify());
  };
  return {
    getSnapshot: () => value,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    focus: () => publish({}),
    blur: () => publish(null),
  };
}

/** One explicit preview opening owns its capability transport until synchronous retirement. */
function createOpening(authority: EntryAuthority, ownsOpening: () => boolean) {
  let retired = false;
  const listeners = new Set<() => void>();
  const generation = authority.connection.getSnapshot();
  const isCurrent = () =>
    !retired &&
    generation !== null &&
    ownsOpening() &&
    authority.isCurrent() &&
    authority.connection.getSnapshot() === generation;
  const connection: CapabilityConnectionProof = {
    getSnapshot: () => (isCurrent() ? generation : null),
    subscribe(notify) {
      listeners.add(notify);
      const stop = authority.subscribe(notify);
      return () => {
        listeners.delete(notify);
        stop();
      };
    },
  };
  return {
    authority,
    isCurrent,
    connection,
    retire() {
      if (retired) return;
      retired = true;
      listeners.forEach((notify) => notify());
    },
  };
}

function unavailable() {
  return (
    <Card className="gap-2 p-4" testID="invoice-draft-entry-unavailable">
      <Text variant="title">Invoice draft unavailable</Text>
      <Text>A current authorized order and connection are required.</Text>
    </Card>
  );
}

type EntryProps = {
  scope: OrderDetailScope;
  orderId: string;
  detailProof: OrderDetailReadProof;
  /** The enclosing deep link or embedded detail visit must still own this order. */
  isLive: () => boolean;
  /** The embedded directory's exact member and stable visit (only for a concrete late refusal). */
  expectedDirectoryMemberId?: string;
  sameDirectoryVisit?: () => boolean;
  onAccessRefused: (error: ApiError) => void;
};

/** The only actual order-host seam for the unissued draft. A seller explicitly opens one view. */
export function OrderInvoiceDraftEntry({
  scope,
  orderId,
  detailProof,
  isLive,
  expectedDirectoryMemberId,
  sameDirectoryVisit,
  onAccessRefused,
}: EntryProps) {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const session = authClient.useSession();
  const sessionId = session.data?.session?.id;
  const sessionUserId = session.data?.session?.userId;
  const userId = session.data?.user?.id;
  const rootProof = root?.proof;
  const rootAuthority = rootProof?.authority;
  const atom = asRootSessionAtom(authClient.$store?.atoms?.session);
  const mounted = useMountedGate();
  const [focus] = useState<FocusProof>(createFocusProof);
  useFocusEffect(
    useCallback(() => {
      focus.focus();
      return focus.blur;
    }, [focus])
  );
  const focused = useSyncExternalStore(focus.subscribe, focus.getSnapshot, noSnapshot);
  // The canonical connection source has positive native service and app foreground proof.
  // Unknown native state and every visibility/network/focus ABA retire the private draft.
  const { source: routeConnection } = useSettingsReadConnection();
  const connection = routeConnection.connection;
  const generation = useSyncExternalStore(connection.subscribe, connection.getSnapshot, noSnapshot);
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscribe,
    selectionProof?.getSnapshot ?? noSnapshot,
    noSnapshot
  );
  const permissionKey = scope.permissions.slice().sort().join(',');
  const ready = Boolean(
    atom &&
    rootProof?.access?.canUseWorkspace &&
    rootAuthority?.kind === 'signed-in' &&
    rootAuthority.userId === userId &&
    rootAuthority.sessionId === sessionId &&
    userId === scope.userId &&
    sessionUserId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error &&
    isSelectionReady &&
    selectedWorkspace?.id === scope.workspaceId &&
    selectedWorkspace.permissions.slice().sort().join(',') === permissionKey &&
    selection?.workspaceId === scope.workspaceId &&
    selection.permissionFingerprint === permissionKey &&
    selection.authority?.userId === userId &&
    selection.authority?.sessionId === sessionId &&
    selection.authority?.client === client &&
    scope.permissions.includes('orders.read') &&
    detailProof.isCurrent() &&
    focused &&
    generation !== null &&
    actorBoundInvoiceDraftPathSchema.safeParse({ workspaceId: scope.workspaceId, orderId }).success
  );

  const authority = useMemo<EntryAuthority | null>(() => {
    if (
      !ready ||
      !root ||
      !rootProof ||
      !selection ||
      !selectionProof ||
      !userId ||
      !sessionId ||
      !atom
    )
      return null;
    // The same exact selection and actual root opening must remain current. Connection,
    // focus or the detail cache may retire independently without borrowing a replacement.
    const exactAuth = () => root.isCurrent(rootProof) && selectionProof.getSnapshot() === selection;
    // Only a concrete refusal uses the captured directory registry/visit across an ordinary
    // session or selection readiness gap. A standalone detail keeps its exact old predicate.
    const sameAuth = () => (sameDirectoryVisit ? sameDirectoryVisit() : isLive() && exactAuth());
    const isCurrent = () =>
      mounted() &&
      isLive() &&
      exactAuth() &&
      focus.getSnapshot() === focused &&
      connection.getSnapshot() === generation &&
      detailProof.isCurrent();
    return {
      client,
      userId,
      sessionId,
      workspaceId: scope.workspaceId,
      orderId,
      ...(expectedDirectoryMemberId ? { expectedDirectoryMemberId } : {}),
      permissions: [...scope.permissions],
      connection,
      isCurrent,
      sameAuth,
      matchesDraft: detailProof.matchesDraft,
      subscribe(notify) {
        const stops = [
          atom.listen(notify),
          selectionProof.subscribe(notify),
          focus.subscribe(notify),
          connection.subscribe(notify),
          detailProof.subscribe(notify),
        ];
        return () => stops.forEach((stop) => stop());
      },
    };
    // The scope permission fingerprint represents the permission array; the root receipt,
    // selection receipt, focus and connection generation are unique identities.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    root,
    rootProof,
    selectionProof,
    selection,
    atom,
    userId,
    sessionId,
    client,
    scope.workspaceId,
    permissionKey,
    orderId,
    mounted,
    isLive,
    expectedDirectoryMemberId,
    sameDirectoryVisit,
    focus,
    focused,
    connection,
    generation,
    detailProof,
  ]);

  const [opened, setOpened] = useState<ReturnType<typeof createOpening> | null>(null);
  const openRef = useRef<typeof opened>(null);
  const [idleEpoch, nextIdle] = useState(0);
  const idle = useMemo(() => ({ authority, idleEpoch }), [authority, idleEpoch]);
  const committed = useRef<object | null>(null);
  useLayoutEffect(() => {
    committed.current = idle;
    const retire = () => {
      if (authority && !authority.isCurrent() && openRef.current?.authority === authority) {
        const opening = openRef.current;
        openRef.current = null;
        opening.retire();
        setOpened(null);
        nextIdle((value) => value + 1);
      }
    };
    const unsubscribe = authority?.subscribe(retire);
    retire();
    return () => {
      unsubscribe?.();
      if (committed.current === idle) committed.current = null;
      if (openRef.current?.authority === authority) {
        const opening = openRef.current;
        openRef.current = null;
        opening.retire();
      }
    };
  }, [authority, idle]);

  // A retained Start from before a close cannot consume the next fresh opening.
  function open() {
    if (!authority || committed.current !== idle || !authority.isCurrent() || openRef.current)
      return;
    committed.current = null;
    const opening = createOpening(authority, () => openRef.current === opening);
    openRef.current = opening;
    setOpened(opening);
  }
  function close() {
    if (!opened || openRef.current !== opened) return;
    openRef.current = null;
    opened.retire();
    committed.current = null;
    setOpened(null);
    nextIdle((value) => value + 1);
  }

  if (!authority || !authority.isCurrent()) return unavailable();
  if (opened?.authority !== authority) {
    return (
      <Card className="gap-2 p-4" testID="invoice-draft-entry">
        <Text variant="title">Invoice draft</Text>
        <Text>Internal review only. No invoice is issued or sent.</Text>
        <Button label="Preview invoice draft" onPress={open} />
      </Card>
    );
  }
  return (
    <>
      <Button label="Close invoice draft" variant="secondary" onPress={close} />
      <CapabilityBoundInvoice
        authority={authority}
        opening={opened}
        onAccessRefused={onAccessRefused}
      />
    </>
  );
}

/** The existing read capability attests the exact current workspace member, not write availability. */
function CapabilityBoundInvoice({
  authority,
  opening,
  onAccessRefused,
}: {
  authority: EntryAuthority;
  opening: ReturnType<typeof createOpening>;
  onAccessRefused: EntryProps['onAccessRefused'];
}) {
  const openingCurrent = opening.isCurrent;
  const [visit] = useState(() => ++proofEpoch);
  const queryClient = useQueryClient();
  function refuse(status: 401 | 403 | 404) {
    // A late refusal from the same authenticated opening may retire the detail even after a close.
    // A replaced actor or selection is never refreshed or denied by that retired result.
    if (authority.sameAuth())
      onAccessRefused(new ApiError(status, 'unknown_error', 'Request failed'));
  }
  const read = useWorkspaceWriteCapabilities({
    enabled: openingCurrent(),
    visitId: visit,
    connection: opening.connection,
    onAccessRefused: (error) => {
      if (error.status === 401 || error.status === 403 || error.status === 404)
        refuse(error.status);
    },
  });
  const capability = read.capability;
  const proof = useMemo<DraftHostProof | null>(() => {
    if (
      !capability ||
      capability.workspaceId !== authority.workspaceId ||
      (authority.expectedDirectoryMemberId !== undefined &&
        capability.memberId !== authority.expectedDirectoryMemberId) ||
      capability.permissions.slice().sort().join(',') !==
        authority.permissions.slice().sort().join(',') ||
      !capability.permissions.includes('orders.read')
    )
      return null;
    return Object.freeze({
      identity: Object.freeze({
        client: authority.client,
        sessionId: authority.sessionId,
        userId: authority.userId,
        memberId: capability.memberId,
        workspaceId: authority.workspaceId,
        orderId: authority.orderId,
      }),
      permissions: Object.freeze([...capability.permissions]),
      epoch: ++proofEpoch,
    });
  }, [authority, capability]);

  // This dedicated SDK uses the same app origin and actual session transport. Its dispatch guard
  // is evaluated after credential acquisition and before every body decode; no URL or auth data
  // is derived from the cached order.
  const [draftClient] = useState(() =>
    createActorBoundInvoiceDraftClient(resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__), {
      auth: {
        usesBrowserCookies: Platform.OS === 'web',
        getCookie: () => authClient.getCookie(),
        captureRequestCurrent: () => openingCurrent,
        captureUnauthorized: () =>
          openingCurrent() ? captureRegisteredSessionRecheck() : undefined,
      },
    })
  );
  const binding = useMemo<InvoiceDraftHostBinding | undefined>(() => {
    if (!proof || !capability) return undefined;
    const current = () => openingCurrent() && read.isCurrent(capability);
    return {
      getSnapshot: () => (current() ? proof : null),
      subscribe: (notify) => {
        const stopAuthority = opening.connection.subscribe(notify);
        // Observers can attach unrelated queries during a parent render. Only settled
        // cache mutations can change the exact capability proof.
        const stopCapability = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === 'updated' || event.type === 'removed') notify();
        });
        return () => {
          stopAuthority();
          stopCapability();
        };
      },
      isCurrent: (candidate) => candidate === proof && current(),
      read: async (candidate, control) => {
        const attempt: InvoiceDraftReadAttempt = Object.freeze({
          ...candidate.identity,
          client: draftClient,
        });
        const response = await readActorBoundInvoiceDraft(
          draftClient,
          attempt,
          (value) => value === attempt && candidate === proof && current() && control.isCurrent(),
          { signal: control.signal }
        );
        if (!control.isCurrent() || !authority.matchesDraft(response.order))
          throw new InvoiceDraftAttemptRetiredError();
        return response;
      },
      refuse: (candidate, status) => {
        if (candidate === proof) refuse(status);
      },
    };
    // Each binding belongs to one exact capability object and its captured opening; the read
    // guard itself consults its imperative query registry, not a mutable render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proof, capability, authority, opening, draftClient, queryClient]);
  if (!openingCurrent() || read.error) return unavailable();
  if (!proof || !binding) {
    return read.isPending ? <Text>Checking invoice draft access…</Text> : unavailable();
  }
  return <InvoiceDraftHost orderId={authority.orderId} binding={binding} />;
}
