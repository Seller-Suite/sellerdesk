import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { createInboxFilterMemory, type InboxFilterMemory } from './filterMemory';
import type { InboxFilterValue, InboxReadVisit } from './types';
import { countActiveInboxFilters } from './utils';

/**
 * Holds the applied secondary filters for one authorized visit. Apply and reset close the sheet, a sheet
 * callback works only for the opening it was created in, and nothing changes once the visit is denied.
 */
export function useInboxFilters(
  visit: Pick<InboxReadVisit, 'refused' | 'isCurrent'>,
  previousApplied?: InboxFilterValue,
  sharedMemory?: InboxFilterMemory
) {
  const [local] = useState(() => createInboxFilterMemory(previousApplied));
  const memory = sharedMemory ?? local;
  const state = useSyncExternalStore(memory.subscribe, memory.getSnapshot, memory.getSnapshot);
  const dispatch = memory.dispatch;
  const { refused, isCurrent: isVisitCurrent } = visit;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A callback from an unmounted reader or a retired visit does nothing.
  const isCurrent = useCallback(() => mounted.current && isVisitCurrent(), [isVisitCurrent]);
  const open = useCallback(() => {
    if (isCurrent()) dispatch({ type: 'open' });
  }, [dispatch, isCurrent]);
  const close = useCallback(
    (session: number) => {
      if (isCurrent()) dispatch({ type: 'close', session });
    },
    [dispatch, isCurrent]
  );
  // `stillValid` is the sheet's own check that the draft and the roster it was applied from are still the current ones.
  const apply = useCallback(
    (session: number, value: InboxFilterValue, stillValid?: () => boolean) => {
      if (isCurrent() && (stillValid?.() ?? true)) dispatch({ type: 'apply', session, value });
    },
    [dispatch, isCurrent]
  );
  const reset = useCallback(
    (session: number) => {
      if (isCurrent()) dispatch({ type: 'reset', session });
    },
    [dispatch, isCurrent]
  );
  return {
    applied: state.applied,
    generation: state.generation,
    isGenerationCurrent: () => memory.getSnapshot().generation === state.generation,
    sheetSession: refused ? null : state.sheetSession,
    activeCount: countActiveInboxFilters(state.applied),
    editor: memory.getEditor(state.sheetSession),
    isCurrent,
    open,
    close,
    apply,
    reset,
  };
}
