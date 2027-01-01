import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';

import { INITIAL_INBOX_SEARCH_STATE } from './constants';
import type { InboxReadVisit, InboxSearchState } from './types';
import { reduceInboxSearch } from './utils';

/**
 * Holds the typed and the applied search for one Inbox visit, in memory only. Typing never reads anything; Find (or Enter) applies
 * the draft, and a callback from an unmounted reader or a retired or refused visit does nothing.
 */
export function useInboxSearch(
  visit: Pick<InboxReadVisit, 'isCurrent'>,
  previous?: InboxSearchState
) {
  const [state, dispatch] = useReducer(reduceInboxSearch, previous ?? INITIAL_INBOX_SEARCH_STATE);
  const { isCurrent: isVisitCurrent } = visit;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A callback from an unmounted reader or a retired visit does nothing.
  const isCurrent = useCallback(() => mounted.current && isVisitCurrent(), [isVisitCurrent]);
  const edit = useCallback(
    (text: string) => {
      if (isCurrent()) dispatch({ type: 'edit', text });
    },
    [isCurrent]
  );
  const submit = useCallback(() => {
    if (isCurrent()) dispatch({ type: 'submit' });
  }, [isCurrent]);
  const clear = useCallback(() => {
    if (isCurrent()) dispatch({ type: 'clear' });
  }, [isCurrent]);
  return {
    draft: state.draft,
    committed: state.committed,
    generation: state.generation,
    invalid: state.invalid,
    edit,
    submit,
    clear,
  };
}
