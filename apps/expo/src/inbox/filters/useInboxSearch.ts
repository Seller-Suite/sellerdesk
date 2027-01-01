import { useCallback, useLayoutEffect, useRef, useState } from 'react';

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
  const [state, setState] = useState(previous ?? INITIAL_INBOX_SEARCH_STATE);
  // An accepted submit updates the authoritative generation before React renders its replacement.
  const liveState = useRef(state);
  const dispatch = useCallback((action: Parameters<typeof reduceInboxSearch>[1]) => {
    const next = reduceInboxSearch(liveState.current, action);
    liveState.current = next;
    setState(next);
  }, []);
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
    [isCurrent, dispatch]
  );
  const submit = useCallback(() => {
    if (isCurrent()) dispatch({ type: 'submit' });
  }, [isCurrent, dispatch]);
  const clear = useCallback(() => {
    if (isCurrent()) dispatch({ type: 'clear' });
  }, [isCurrent, dispatch]);
  return {
    draft: state.draft,
    committed: state.committed,
    generation: state.generation,
    isGenerationCurrent: () => liveState.current.generation === state.generation,
    invalid: state.invalid,
    edit,
    submit,
    clear,
  };
}
