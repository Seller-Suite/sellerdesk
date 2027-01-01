import { createIdempotencyKey, useApiClient } from '@repo/api-client';
import { orderCurrencySchema, type CreateManualOrderInput } from '@repo/contracts';
import { useLayoutEffect, useRef, useState } from 'react';

import type { DispatchGuard, SubmissionState } from '../createOrderSubmission/types';
import { buildPermissionsKey } from '../utils';
import type { OrderWriteCapability, ScreenScope, VerifyOrderWrite } from './types';

// Compare a host grant to the exact opening and effective permissions.
export function visitKey(scope: ScreenScope) {
  return JSON.stringify([
    scope.sessionId,
    scope.userId,
    scope.workspaceId,
    scope.openId,
    scope.currency,
    buildPermissionsKey(scope.permissions),
  ]);
}

// One active selection owns retries. Old handlers cannot act after replacement or unmount.
export function useSubmission(
  scope: ScreenScope,
  capability: OrderWriteCapability | undefined,
  deny: () => void,
  verifyWrite: VerifyOrderWrite | undefined,
  online = true
) {
  const client = useApiClient();
  const coordinator =
    capability?.orderWritesEnabled === true &&
    capability.client === client &&
    visitKey(capability.scope) === visitKey(scope)
      ? capability.coordinator
      : undefined;
  type Visit = ReturnType<OrderWriteCapability['coordinator']['open']>;
  // The live connection flag, so a press handler retained from an earlier render sees a later drop.
  const connected = useRef(online);
  useLayoutEffect(() => {
    connected.current = online;
  });
  const [state, setState] = useState<SubmissionState | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const active = useRef<Visit | null>(null);
  const [usedProofs] = useState(() => new WeakSet<object>());
  const verification = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const sequence = useRef(0);
  const [choice, setChoice] = useState<{ customerId: string | null; visit: number }>({
    customerId: null,
    visit: 0,
  });

  // Retire the coordinator synchronously on a selection change, including A to B to A.
  function choose(customerId: string | null) {
    if (verification.current) return;
    if (
      active.current &&
      !['ready', 'invalid', 'keyUnavailable'].includes(active.current.getState().status)
    )
      return;
    active.current?.close();
    const id = ++sequence.current;
    const next =
      coordinator && customerId
        ? coordinator.open(
            client,
            { ...scope, customerId, selectionId: String(id), writeAccess: true },
            createIdempotencyKey
          )
        : null;
    active.current = next;
    setVisit(next);
    setChoice({ customerId, visit: id });
    setState(next?.getState() ?? null);
  }
  useLayoutEffect(
    () => () => {
      verification.current?.abort();
      verification.current = null;
      active.current?.close();
      active.current = null;
    },
    []
  );

  // Only a direct user action dispatches. Retry accepts no replacement draft.
  async function run(input?: CreateManualOrderInput) {
    // While offline nothing is verified or sent, and the private draft stays where it is.
    if (!connected.current) return;
    if (!visit || visit !== active.current || verification.current || !verifyWrite || !capability)
      return;
    const before = visit.getState().status;
    if (input ? !['ready', 'invalid', 'keyUnavailable'].includes(before) : before !== 'uncertain')
      return;
    // Allocate no key and issue no mutation while the fresh read is outstanding.
    const attempt = new AbortController();
    verification.current = attempt;
    setChecking(true);
    const identity = visitKey(scope);
    const memberId = capability.memberId;
    const signal = attempt.signal;
    let allowed = false;
    let guard: DispatchGuard | undefined;
    try {
      const read = await verifyWrite({
        action: input ? 'submit' : 'retry',
        client,
        signal,
        memberId,
        scope: Object.freeze({ ...scope, permissions: Object.freeze([...scope.permissions]) }),
      });
      if (signal.aborted || active.current !== visit || verification.current !== attempt) return;
      const proof = read?.proof;
      const currency = orderCurrencySchema.safeParse(proof?.currency);
      allowed =
        read !== null &&
        !!proof &&
        !usedProofs.has(proof) &&
        read.signal === signal &&
        read.client === client &&
        currency.success &&
        proof.canCreateOrder === true &&
        proof.memberId === memberId &&
        proof.workspaceId === scope.workspaceId &&
        currency.data === scope.currency &&
        buildPermissionsKey(proof.permissions) === buildPermissionsKey(scope.permissions) &&
        capability.memberId === memberId &&
        capability.client === client &&
        capability.coordinator === coordinator &&
        capability.orderWritesEnabled === true &&
        visitKey(capability.scope) === identity &&
        visitKey(scope) === identity &&
        read.isCurrent(proof) === true;
      if (allowed && proof) {
        usedProofs.add(proof);
        // Re-proved synchronously by the coordinator immediately before the request leaves.
        guard = {
          signal,
          isCurrent: () =>
            active.current === visit &&
            visitKey(scope) === identity &&
            read.isCurrent(proof) === true,
        };
      }
    } catch {
      allowed = false;
    }
    if (signal.aborted || active.current !== visit || verification.current !== attempt) return;
    verification.current = null;
    setChecking(false);
    if (!allowed || visit.getState().status !== before) {
      // Closing an uncertain retry retains only the coordinator's reconciliation marker.
      visit.close();
      active.current = null;
      deny();
      return;
    }
    const request = input ? visit.submit(input, guard) : visit.retry(guard);
    setState(visit.getState());
    await request;
    if (active.current !== visit) return;
    const result = visit.getState();
    if (
      result.status === 'closed' ||
      (result.status === 'rejected' && [401, 403, 404].includes(result.httpStatus))
    ) {
      deny();
      return;
    }
    setState(result);
  }
  return { state, run, choice, choose, checking };
}
