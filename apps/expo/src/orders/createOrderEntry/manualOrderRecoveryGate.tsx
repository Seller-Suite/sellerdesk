import { Box, Button, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import type { createRegisteredOrderDispatch } from './registeredOrderDispatch';

type Dispatch = ReturnType<typeof createRegisteredOrderDispatch>;
type Answer = Awaited<ReturnType<Dispatch['resolve']>>;
type Visit = Readonly<{
  owner: Dispatch;
  epoch: symbol;
  revision: symbol | null;
  running: boolean;
  result: Answer | null;
}>;
type Inspection = Readonly<{ owner: Dispatch; promise: Promise<Answer> }>;

/**
 * Dedicated guarded gate; neither a remote ID nor a list-derived match is used.
 * The owner creates a new dispatch object for each root/member/selection/connection opening.
 * This gate is not mounted by either production route yet.
 */
export function ManualOrderRecoveryGate({
  dispatch,
  children,
  onRefreshOrders,
  verifyRecovery,
}: {
  dispatch: Dispatch;
  children: ReactNode;
  onRefreshOrders: () => void;
  verifyRecovery?: (
    signal: AbortSignal
  ) => Promise<{ signal: AbortSignal; isCurrent: () => boolean } | null>;
}) {
  const [answer, setAnswer] = useState<{
    owner: Dispatch;
    epoch: symbol;
    revision: symbol;
    result: Answer;
  } | null>(null);
  const active = useRef<Visit | null>(null);
  const owner = useRef<Dispatch | null>(null);
  const inspection = useRef<Inspection | null>(null);
  useLayoutEffect(() => {
    // A different owner is a different opening, even if React batches several transitions.
    // Do not permit a previously replaced owner to reactivate through an ABA.
    if (owner.current && owner.current !== dispatch) {
      owner.current.retire();
      inspection.current = null;
    }
    owner.current = dispatch;
    const visit = {
      owner: dispatch,
      epoch: Symbol(),
      revision: null,
      running: true,
      result: null,
    };
    active.current = visit;
    // StrictMode replays layout effects on the same committed opening. Join its existing
    // inspection rather than treating the first inspection's in-flight claim as a refusal.
    const pending = inspection.current;
    const request =
      pending?.owner === dispatch ? pending : { owner: dispatch, promise: dispatch.inspect() };
    inspection.current = request;
    const finish = (result: Answer) => {
      if (inspection.current === request) inspection.current = null;
      if (active.current !== visit || !dispatch.isCurrent()) return;
      const revision = Symbol();
      active.current = { ...visit, revision, running: false, result };
      setAnswer({ owner: dispatch, epoch: visit.epoch, revision, result });
    };
    void request.promise.then(finish, () => finish({ status: 'blocked' }));
    return () => {
      // Every retained gate callback loses its epoch synchronously. The owner's root/profile
      // lease remains the synchronous guard on dispatch itself. Only defer the irreversible
      // retire until we can distinguish an actual unmount from StrictMode's immediate replay.
      if (active.current?.epoch === visit.epoch) active.current = null;
      void Promise.resolve().then(() => {
        if (owner.current === dispatch && active.current?.owner !== dispatch) {
          owner.current = null;
          inspection.current = null;
          dispatch.retire();
        }
      });
    };
  }, [dispatch]);
  if (answer?.owner !== dispatch || !dispatch.isCurrent())
    return <Text accessibilityLiveRegion="polite">Checking earlier order attempts…</Text>;
  // The render owns immutable answer/epoch state, and the ref owns synchronous claim/retirement.
  function claim() {
    const visit = active.current;
    if (
      !visit ||
      !answer ||
      visit.owner !== dispatch ||
      visit.epoch !== answer.epoch ||
      visit.revision !== answer.revision ||
      visit.result !== answer.result ||
      visit.running ||
      !dispatch.isCurrent()
    )
      return null;
    const claimed = { ...visit, running: true };
    active.current = claimed;
    return claimed;
  }
  async function resolve(explicitFence: boolean) {
    const claimed = claim();
    if (!claimed) return;
    const controller = new AbortController();
    let result: Answer;
    try {
      const guard = verifyRecovery ? await verifyRecovery(controller.signal) : undefined;
      if (active.current !== claimed || !dispatch.isCurrent()) return;
      result =
        verifyRecovery && !guard
          ? { status: 'blocked' }
          : await dispatch.resolve({ explicitFence }, guard ?? undefined);
    } catch {
      result = { status: 'blocked' };
    }
    if (active.current !== claimed || !dispatch.isCurrent()) return;
    const revision = Symbol();
    active.current = { ...claimed, revision, running: false, result };
    setAnswer({ owner: dispatch, epoch: claimed.epoch, revision, result });
  }
  if (answer.result.status === 'clear' || answer.result.status === 'definitive_not_committed')
    return <>{children}</>;
  if (answer.result.status === 'committed') {
    return (
      <Box className="gap-2">
        <Text accessibilityRole="alert">
          An earlier order was confirmed by the server. Refresh Orders to locate it.
        </Text>
        <Button
          label="Refresh Orders"
          onPress={() => {
            if (!claim()) return;
            dispatch.retire();
            onRefreshOrders();
          }}
        />
      </Box>
    );
  }
  return (
    <Box className="gap-2">
      <Text accessibilityRole="alert">
        An earlier order attempt is unresolved. New orders are blocked until the server confirms its
        outcome.
      </Text>
      <Button label="Check status" onPress={() => void resolve(false)} />
      <Button
        label="Cancel unresolved attempt if not committed"
        variant="secondary"
        onPress={() => void resolve(true)}
      />
    </Box>
  );
}
