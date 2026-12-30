import { searchOrderCustomers, useApiClient } from '@repo/api-client';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { OrderWorkspaceScope } from '../types';
import { buildAccessScopeKey } from '../utils';

import type {
  CustomerPickerAccessRefusal,
  CustomerPickerFailureKind,
  CustomerPickerItem,
  CustomerPickerPhase,
  CustomerPickerSelection,
  CustomerPickerState,
} from './types';
import {
  buildCustomerSearchBody,
  canUseCustomerPicker,
  classifyCustomerSearchFailure,
  createInitialPickerState,
  isCustomerAccessRefusal,
  isCustomerSearchRetryable,
} from './utils';
import { CUSTOMER_PICKER_STRINGS } from './constants';

export type UseCustomerPickerOptions = {
  /** The signed-in user, workspace and role the caller already resolved; any change of them starts the picker afresh. */
  scope: OrderWorkspaceScope;
  /** Told whenever the chosen customer changes, including when a scope change or lost access clears it. */
  onSelectionChange?: (selection: CustomerPickerSelection | null) => void;
  /** An actual server 401/403/404; local permission absence alone is not a server refusal. */
  onAccessLost?: (reason: CustomerPickerAccessRefusal) => void;
  /** Local preview only; real manual orders require a saved customer. */
  allowGuest?: boolean;
};

/** What the picker offers a screen: its current state and the only ways to change it. */
export type CustomerPickerController = {
  draft: string;
  fieldError: string | null;
  phase: CustomerPickerPhase;
  selection: CustomerPickerSelection | null;
  /** The reason the lookup is closed to this member (missing permission or a 401, 403 or 404), or null while it is open. */
  accessRefusal: CustomerPickerFailureKind | null;
  canRetry: boolean;
  changeDraft: (text: string) => void;
  clearDraft: () => void;
  submitSearch: () => void;
  retrySearch: () => void;
  selectCustomer: (customer: CustomerPickerItem) => void;
  selectGuest: () => void;
  clearSelection: () => void;
};

/**
 * Runs the private customer lookup for the manual order form. A search is sent only when the member submits text
 * that passes the contract; it is never cached, persisted or put in a URL. A scope change, new submit, edit,
 * clear or unmount aborts the request in flight, and an answer from an earlier request or scope is discarded.
 * Plain state is used on purpose instead of a query cache, which would keep search text and results.
 */
export function useCustomerPicker({
  scope,
  onSelectionChange,
  onAccessLost,
  allowGuest = false,
}: UseCustomerPickerOptions): CustomerPickerController {
  const client = useApiClient();
  const scopeKey = buildAccessScopeKey(scope);
  const permitted = canUseCustomerPicker(scope);
  // A new visit to the same scope after A → B → A must still invalidate callbacks from the first visit.
  const token = useMemo(() => ({ initial: createInitialPickerState(scopeKey) }), [scopeKey]);
  const [rendered, setRendered] = useState(() => ({ token, state: token.initial }));
  const active = useRef<{ token: typeof token; state: CustomerPickerState } | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const announcedSelection = useRef<CustomerPickerSelection | null>(null);
  const selectionListener = useRef(onSelectionChange);
  const accessLostListener = useRef(onAccessLost);
  // Guest policy may change without reopening a denied scope. Retained old preview callbacks expire.
  const guestToken = useMemo(() => ({ allowed: allowGuest }), [allowGuest]);
  const activeGuestPolicy = useRef<typeof guestToken | null>(null);

  // Never show state from a different visit, even before layout effects run.
  const view = rendered.token === token ? rendered.state : token.initial;
  if (rendered.token !== token) {
    setRendered({ token, state: view });
  }

  useLayoutEffect(() => {
    selectionListener.current = onSelectionChange;
    accessLostListener.current = onAccessLost;
  }, [onSelectionChange, onAccessLost]);

  // Install the new scope before the UI can accept another action. Invalidate retained handlers on
  // both scope change and unmount, including handlers from an earlier visit to the same workspace.
  useLayoutEffect(() => {
    active.current = { token, state: token.initial };
    if (announcedSelection.current !== null) {
      announcedSelection.current = null;
      selectionListener.current?.(null);
    }
    return () => {
      if (active.current?.token !== token) return;
      active.current = null;
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [token]);

  useLayoutEffect(() => {
    activeGuestPolicy.current = guestToken;
    const current = active.current;
    if (!guestToken.allowed && current?.state.selection?.kind === 'guest') {
      const state = { ...current.state, selection: null };
      current.state = state;
      setRendered({ token: current.token, state });
      announcedSelection.current = null;
      selectionListener.current?.(null);
    }
    return () => {
      activeGuestPolicy.current = null;
    };
  }, [guestToken]);

  /** Checks the current visit's permission or its permanent server refusal latch. */
  function refusalOf(current: CustomerPickerState): CustomerPickerFailureKind | null {
    if (!permitted) return 'forbidden';
    const failure = current.phase.kind === 'failed' ? current.phase.failure : null;
    return failure && isCustomerAccessRefusal(failure) ? failure : null;
  }

  const accessRefusal = refusalOf(view);
  const selection =
    accessRefusal || (!allowGuest && view.selection?.kind === 'guest') ? null : view.selection;

  // Imperative handlers may be retained by callers. Always read the live state and check the
  // visit token and denial latch, rather than relying on the render that supplied the handler.
  function currentOpenState(): CustomerPickerState | null {
    const current = active.current;
    if (current?.token !== token || refusalOf(current.state)) return null;
    return current.state;
  }

  function updateScope(change: (previous: CustomerPickerState) => CustomerPickerState) {
    const current = active.current;
    if (current?.token !== token) return;
    const next = change(current.state);
    current.state = next;
    setRendered({ token, state: next });
  }

  /** Stops any search in flight so its answer can never be shown. */
  function abortSearch() {
    inFlight.current?.abort();
    inFlight.current = null;
  }

  /** Records the new selection and tells the caller, unless it is the one already announced. */
  function announceSelection(next: CustomerPickerSelection | null) {
    if (active.current?.token !== token || announcedSelection.current === next) return;
    announcedSelection.current = next;
    selectionListener.current?.(next);
  }

  /** Sends one search for the given text if the member may and the text is valid; otherwise explains why not, without a request. */
  function runSearch(text: string) {
    if (!currentOpenState()) return;
    const built = buildCustomerSearchBody(text);
    abortSearch();
    if (!built.ok) {
      updateScope((previous) => ({
        ...previous,
        phase: { kind: 'idle' },
        fieldError: CUSTOMER_PICKER_STRINGS.invalidSearch,
      }));
      return;
    }
    const { search } = built.body;
    const controller = new AbortController();
    inFlight.current = controller;
    updateScope((previous) => ({
      ...previous,
      fieldError: null,
      phase: { kind: 'loading', search },
    }));

    /** Whether this request is still the one the picker is waiting for. */
    const isCurrent = () =>
      active.current?.token === token &&
      !controller.signal.aborted &&
      inFlight.current === controller;

    searchOrderCustomers(client, scope.workspaceId, built.body, { signal: controller.signal }).then(
      (response) => {
        if (!isCurrent()) return;
        inFlight.current = null;
        updateScope((previous) => ({
          ...previous,
          phase: { kind: 'success', search, items: response.items, hasMore: response.hasMore },
        }));
      },
      (error: unknown) => {
        // A real access refusal belongs to the active scope even if the user refined an older
        // request. Ignore earlier visits entirely; a cancelled network error is not a refusal.
        const current = active.current;
        if (current?.token !== token) return;
        const kind = classifyCustomerSearchFailure(error);
        if (isCustomerAccessRefusal(kind)) {
          if (refusalOf(current.state)) return;
          abortSearch();
          const notifyAccessLost = accessLostListener.current;
          updateScope((previous) => ({
            ...previous,
            draft: '',
            fieldError: null,
            phase: { kind: 'failed', search: '', failure: kind },
            selection: null,
          }));
          announceSelection(null);
          notifyAccessLost?.(kind);
          return;
        }
        if (!isCurrent()) return;
        inFlight.current = null;
        updateScope((previous) =>
          kind === 'invalid'
            ? {
                ...previous,
                phase: { kind: 'idle' },
                fieldError: CUSTOMER_PICKER_STRINGS.invalidSearchServer,
              }
            : {
                ...previous,
                phase: { kind: 'failed', search, failure: kind },
              }
        );
      }
    );
  }

  /** Keeps the typed text; editing drops the results and any request, so what is listed always matches what was submitted. */
  function changeDraft(text: string) {
    if (!currentOpenState()) return;
    abortSearch();
    updateScope((previous) => ({
      ...previous,
      draft: text,
      phase: { kind: 'idle' },
      fieldError: null,
    }));
  }

  /** Empties the search box and everything it found. */
  function clearDraft() {
    changeDraft('');
  }

  /** Sends the typed text as an explicit search; a search already running is not repeated. */
  function submitSearch() {
    const current = currentOpenState();
    if (!current || current.phase.kind === 'loading') return;
    runSearch(current.draft);
  }

  /** Sends the failed search again, only when the failure was in transit. */
  function retrySearch() {
    const current = currentOpenState();
    if (
      !current ||
      current.phase.kind !== 'failed' ||
      !isCustomerSearchRetryable(current.phase.failure)
    )
      return;
    runSearch(current.phase.search);
  }

  /** Chooses a customer from the results and drops the search text and the rest of the results. */
  function selectCustomer(customer: CustomerPickerItem) {
    const current = currentOpenState();
    if (!current || current.phase.kind !== 'success') return;
    const match = current.phase.items.find((item) => item.customerId === customer.customerId);
    if (!match) return;
    abortSearch();
    const next: CustomerPickerSelection = { kind: 'customer', customer: match };
    updateScope((previous) => ({
      ...previous,
      draft: '',
      phase: { kind: 'idle' },
      fieldError: null,
      selection: next,
    }));
    announceSelection(next);
  }

  /** Opt-in preview only; retained callbacks cannot revive a disabled guest choice. */
  function selectGuest() {
    if (!currentOpenState() || !guestToken.allowed || activeGuestPolicy.current !== guestToken)
      return;
    abortSearch();
    const next: CustomerPickerSelection = { kind: 'guest' };
    updateScope((previous) => ({
      ...previous,
      draft: '',
      phase: { kind: 'idle' },
      fieldError: null,
      selection: next,
    }));
    announceSelection(next);
  }

  /** Removes the chosen customer or guest choice. */
  function clearSelection() {
    if (!currentOpenState()) return;
    updateScope((previous) => ({ ...previous, selection: null }));
    announceSelection(null);
  }

  return {
    draft: view.draft,
    fieldError: view.fieldError,
    phase: view.phase,
    selection,
    accessRefusal,
    canRetry: view.phase.kind === 'failed' && isCustomerSearchRetryable(view.phase.failure),
    changeDraft,
    clearDraft,
    submitSearch,
    retrySearch,
    selectCustomer,
    selectGuest,
    clearSelection,
  };
}
