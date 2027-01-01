import { ApiError } from '@repo/api-client';
import {
  actorBoundInvoiceDraftResponseSchema,
  type ActorBoundInvoiceDraftResponse,
  type Permission,
} from '@repo/contracts';
import { Card, Text } from '@repo/ui';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

import { InvoiceDraftPreviewPanel } from './invoiceDraftPreview';
import {
  createInvoiceDraftReadController,
  type InvoiceDraftIdentity,
  type InvoiceDraftOpening,
} from './model';

/** Exact immutable authority from the eventual F/root + workspace member/selection + connection
 * + focused order opening. A new epoch/object is mandatory on every retirement, even A→B→A. */
export type DraftHostProof = Readonly<{
  identity: InvoiceDraftIdentity;
  permissions: readonly Permission[];
  epoch: number;
}>;

/** Staged transport boundary, NOT today's GET /orders/:id. That GET does not compare the expected
 * member supplied by the host, nor attest its actual member/workspace. Actual activation requires
 * separately reviewed actor-bound read with the same RR order projection and final original session
 * reread, plus F's exact original-dispatch proof. No fake attestation from local cache is permitted. */
export type InvoiceDraftHostBinding = {
  getSnapshot: () => DraftHostProof | null;
  subscribe: (notify: () => void) => () => void;
  isCurrent: (proof: DraftHostProof) => boolean;
  read: (
    proof: DraftHostProof,
    control: { signal: AbortSignal; isCurrent: () => boolean }
  ) => Promise<ActorBoundInvoiceDraftResponse>;
  /** Routes a real sanitized refusal to the captured same-auth latch; retired identities never refresh a new actor. */
  refuse: (proof: DraftHostProof, status: 401 | 403 | 404) => void;
};
const noProof = () => null;
function sameAuth(left: InvoiceDraftIdentity, right: InvoiceDraftIdentity) {
  return (
    left.client === right.client &&
    left.sessionId === right.sessionId &&
    left.userId === right.userId &&
    left.memberId === right.memberId &&
    left.workspaceId === right.workspaceId
  );
}
function Unavailable() {
  return (
    <Card className="gap-2 p-4" testID="invoice-draft-host-unavailable">
      <Text accessibilityRole="header" variant="title">
        Invoice draft unavailable
      </Text>
      <Text>A current authorized order is required to preview a draft.</Text>
    </Card>
  );
}

/** Internal preview host only. Not exported or mounted by any existing order screen or route. */
export function InvoiceDraftHost({
  orderId,
  binding,
}: {
  orderId: string;
  binding?: InvoiceDraftHostBinding;
}) {
  if (!binding || !orderId) return <Unavailable />;
  return <BoundInvoiceDraftHost orderId={orderId} binding={binding} />;
}

function BoundInvoiceDraftHost({
  orderId,
  binding,
}: {
  orderId: string;
  binding: InvoiceDraftHostBinding;
}) {
  const proof = useSyncExternalStore(binding.subscribe, binding.getSnapshot, noProof);
  if (
    !proof ||
    proof.identity.orderId !== orderId ||
    !proof.permissions.includes('orders.read') ||
    !Number.isSafeInteger(proof.epoch) ||
    proof.epoch < 1 ||
    !binding.isCurrent(proof)
  )
    return <Unavailable />;
  return <CurrentDraft binding={binding} proof={proof} />;
}

function CurrentDraft({
  proof,
  binding,
}: {
  proof: DraftHostProof;
  binding: InvoiceDraftHostBinding;
}) {
  const [controller] = useState(createInvoiceDraftReadController);
  type Registration = {
    proof: DraftHostProof;
    binding: InvoiceDraftHostBinding;
    opening: InvoiceDraftOpening;
  };
  const [registration] = useState(() => {
    let value: Registration | null = null;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set(next: Registration | null) {
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  const registered = useSyncExternalStore(registration.subscribe, registration.get, noProof);
  // Subscribe before issuing the read. Retire data immediately on actor/read-proof change, even if
  // the parent hasn't painted or unmounted yet. The controller's epoch independently retires data.
  useLayoutEffect(() => {
    const opening = controller.beginOpening(proof.identity);
    const abort = new AbortController();
    const current = () =>
      !abort.signal.aborted && binding.getSnapshot() === proof && binding.isCurrent(proof);
    const retire = () => {
      abort.abort();
      // Retired async completions must never retire the controller's newer opening.
      if (controller.source.getEpoch() === opening.epoch) controller.retire();
    };
    const unsubscribe = binding.subscribe(() => {
      if (!current()) retire();
    });
    if (!current()) retire();
    const active = { proof, binding, opening };
    registration.set(active);
    // read belongs to this captured registration, not a later render. Awaiting a credential or
    // response must honor current again inside the port, at dispatch and around body decoding.
    void Promise.resolve().then(async () => {
      if (!current()) return;
      try {
        const result = await binding.read(proof, { signal: abort.signal, isCurrent: current });
        if (!current()) return;
        const parsed = actorBoundInvoiceDraftResponseSchema.safeParse(result);
        if (!parsed.success) {
          retire();
          return;
        }
        const answer = parsed.data;
        if (
          answer.memberId !== proof.identity.memberId ||
          answer.workspaceId !== proof.identity.workspaceId ||
          answer.order.id !== proof.identity.orderId
        ) {
          retire();
          return;
        }
        controller.publishProjection(opening, proof.permissions, answer.order);
      } catch (error) {
        // A genuine late refusal remains authoritative for the original actor only. No raw body
        // enters UI or error storage; F is responsible for same-auth latch and scoped refresh.
        try {
          if (
            error instanceof ApiError &&
            (error.status === 401 || error.status === 403 || error.status === 404)
          )
            binding.refuse(proof, error.status);
        } catch {
          // A broken trusted refusal callback must not escape this detached task or leave the
          // same-authority local preview visible. Never touch the next distinct actor.
          const next = binding.getSnapshot();
          if (next && sameAuth(proof.identity, next.identity)) controller.retire();
        } finally {
          retire();
        }
      }
    });
    return () => {
      unsubscribe();
      retire();
      if (registration.get() === active) registration.set(null);
    };
  }, [proof, binding, controller, registration]);
  // An old registered opening cannot render on the first pass of a replacement proof or binding.
  if (!registered || registered.proof !== proof || registered.binding !== binding)
    return <Unavailable />;
  return <InvoiceDraftPreviewPanel source={controller.source} opening={registered.opening} />;
}
