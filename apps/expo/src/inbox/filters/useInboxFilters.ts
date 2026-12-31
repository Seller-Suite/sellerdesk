import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';

import { INITIAL_INBOX_FILTER_STATE } from './constants';
import type { InboxFilterValue, InboxReadVisit } from './types';
import { countActiveInboxFilters, reduceInboxFilters } from './utils';

/**
 * Holds the applied secondary filters for one authorized visit. Apply and reset close the sheet, a sheet
 * callback works only for the opening it was created in, and nothing changes once the visit is denied.
 */
export function useInboxFilters(visit: Pick<InboxReadVisit, 'refused' | 'isCurrent'>) {
  const [state, dispatch] = useReducer(reduceInboxFilters, INITIAL_INBOX_FILTER_STATE);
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
  }, [isCurrent]);
  const close = useCallback(
    (session: number) => {
      if (isCurrent()) dispatch({ type: 'close', session });
    },
    [isCurrent]
  );
  // `stillValid` is the sheet's own check that the draft and the roster it was applied from are still the current ones.
  const apply = useCallback(
    (session: number, value: InboxFilterValue, stillValid?: () => boolean) => {
      if (isCurrent() && (stillValid?.() ?? true)) dispatch({ type: 'apply', session, value });
    },
    [isCurrent]
  );
  const reset = useCallback(
    (session: number) => {
      if (isCurrent()) dispatch({ type: 'reset', session });
    },
    [isCurrent]
  );
  return {
    applied: state.applied,
    generation: state.generation,
    sheetSession: refused ? null : state.sheetSession,
    activeCount: countActiveInboxFilters(state.applied),
    open,
    close,
    apply,
    reset,
  };
}
