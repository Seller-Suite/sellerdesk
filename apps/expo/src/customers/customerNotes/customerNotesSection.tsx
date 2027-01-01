import {
  customerNotesPageSchema,
  customerNotesPathSchema,
  customerNotesRequestSchema,
} from '@repo/contracts';
import { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { CustomerNotesPanel } from './customerNotesPanel';
import type { CustomerNotesOpening, CustomerNotesViewState } from './types';

const unavailable = () => 'unavailable' as const;

function authorized(opening: CustomerNotesOpening): boolean {
  return (
    Boolean(opening.openingId && opening.scope.sessionId) &&
    customerNotesPathSchema.safeParse({
      workspaceId: opening.scope.workspaceId,
      customerId: opening.scope.customerId,
    }).success &&
    customerNotesRequestSchema.safeParse({
      expectedMemberId: opening.scope.memberId,
      expectedUserId: opening.scope.userId,
    }).success &&
    opening.access.readStatus() === 'ready' &&
    opening.access.isCurrent() === true
  );
}

function refusal(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

type Run = {
  opening: CustomerNotesOpening;
  active: boolean;
  denied: boolean;
  controller: AbortController | null;
};
type View = { opening: CustomerNotesOpening; state: CustomerNotesViewState };

function OpeningView({ opening }: { opening: CustomerNotesOpening }) {
  const runRef = useRef<Run | null>(null);
  const renderRef = useRef<object | null>(null);
  const [view, setView] = useState<View>({ opening, state: { kind: 'loading' } });
  const renderToken = {};
  useLayoutEffect(() => {
    renderRef.current = renderToken;
    return () => {
      if (renderRef.current === renderToken) renderRef.current = null;
    };
  });

  const start = useCallback((run: Run, cursor?: string) => {
    if (
      runRef.current !== run ||
      !run.active ||
      run.denied ||
      run.controller ||
      !authorized(run.opening)
    )
      return;
    const captured = run.opening;
    const controller = new AbortController();
    run.controller = controller;
    const live = () =>
      runRef.current === run &&
      run.active &&
      !run.denied &&
      run.controller === controller &&
      !controller.signal.aborted &&
      authorized(captured);
    setView({ opening: captured, state: { kind: 'loading' } });
    void (async () => {
      try {
        if (!live()) return;
        const raw = await captured.read(captured.scope, {
          ...(cursor === undefined ? {} : { cursor }),
          signal: controller.signal,
          isCurrent: live,
        });
        if (!live()) return;
        const page = customerNotesPageSchema.parse(raw);
        const { workspaceId, customerId, memberId } = captured.scope;
        if (
          page.workspaceId.toLowerCase() !== workspaceId.toLowerCase() ||
          page.customerId.toLowerCase() !== customerId.toLowerCase() ||
          page.memberId.toLowerCase() !== memberId.toLowerCase() ||
          (cursor !== undefined && page.nextCursor === cursor)
        )
          throw new Error('Customer notes scope mismatch.');
        if (live()) setView({ opening: captured, state: { kind: 'page', page, cursor } });
      } catch (error) {
        // Never discard an actual late denial for its captured actor authority. The supplied latch
        // belongs to that original visit and can invalidate other current reads of the same visit.
        if (refusal(error)) {
          run.denied = true;
          if (runRef.current === run && run.active)
            setView({ opening: captured, state: { kind: 'denied' } });
          captured.access.refuse();
        } else if (live()) {
          setView({ opening: captured, state: { kind: 'failed' } });
        }
      } finally {
        if (run.controller === controller) run.controller = null;
      }
    })();
  }, []);

  useLayoutEffect(() => {
    const run: Run = { opening, active: true, denied: false, controller: null };
    runRef.current = run;
    start(run);
    return () => {
      run.active = false;
      run.controller?.abort();
      if (runRef.current === run) runRef.current = null;
    };
  }, [opening, start]);

  const state: CustomerNotesViewState =
    view.opening === opening && authorized(opening) ? view.state : { kind: 'loading' };
  const dispatch = (cursor?: string) => {
    const run = runRef.current;
    if (renderRef.current === renderToken && run?.opening === opening && view.opening === opening)
      start(run, cursor);
  };

  const next = state.kind === 'page' ? state.page.nextCursor : null;
  return (
    <CustomerNotesPanel
      state={state}
      onRetry={state.kind === 'failed' ? () => dispatch() : undefined}
      onNext={next ? () => dispatch(next) : undefined}
      onNewest={state.kind === 'page' && state.cursor ? () => dispatch() : undefined}
    />
  );
}

/** Private no-store staged panel. No cache, no polling, no offline request or auto-replay. */
export function CustomerNotesSection({ opening }: { opening: CustomerNotesOpening | null }) {
  const subscribe = useCallback(
    (listener: () => void) => opening?.access.subscribe(listener) ?? (() => undefined),
    [opening]
  );
  const snapshot = useCallback(() => {
    if (!opening) return 'unavailable';
    const status = opening.access.readStatus();
    return status === 'ready' && !authorized(opening) ? 'unavailable' : status;
  }, [opening]);
  const status = useSyncExternalStore(subscribe, snapshot, unavailable);
  if (status === 'denied') return <CustomerNotesPanel state={{ kind: 'denied' }} />;
  if (!opening || status !== 'ready' || !authorized(opening))
    return <CustomerNotesPanel state={{ kind: 'unavailable' }} />;
  return <OpeningView key={opening.openingId} opening={opening} />;
}
