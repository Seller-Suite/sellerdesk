import { INITIAL_INBOX_FILTER_STATE } from './constants';
import type {
  InboxFilterAction,
  InboxFilterDraft,
  InboxFilterErrors,
  InboxFilterState,
  InboxFilterValue,
} from './types';
import { draftFromInboxFilter, reduceInboxFilters } from './utils';

type EditorSnapshot = {
  draft: InboxFilterDraft;
  channelId?: string;
  errors: InboxFilterErrors;
};

/** Local-only form input for one sheet opening. No roster labels, records or request capability. */
export function createInboxFilterEditorMemory(value: InboxFilterValue) {
  let snapshot: EditorSnapshot = {
    draft: draftFromInboxFilter(value),
    channelId: value.channelId,
    errors: {},
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(current: EditorSnapshot, next: EditorSnapshot) {
      if (snapshot !== current) return;
      snapshot = next;
      listeners.forEach((listener) => listener());
    },
  };
}
export type InboxFilterEditorMemory = ReturnType<typeof createInboxFilterEditorMemory>;

/** Lives only in one exact root/selection memory; dispatch is pure, never a transport action. */
export function createInboxFilterMemory(previousApplied?: InboxFilterValue) {
  let state: InboxFilterState = { ...INITIAL_INBOX_FILTER_STATE, applied: previousApplied ?? {} };
  let editor: InboxFilterEditorMemory | undefined;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    getEditor: (session: number | null) =>
      session !== null && state.sheetSession === session ? editor : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action: InboxFilterAction) {
      const next = reduceInboxFilters(state, action);
      if (next === state) return;
      if (next.sheetSession !== state.sheetSession)
        editor =
          next.sheetSession === null ? undefined : createInboxFilterEditorMemory(next.applied);
      state = next;
      listeners.forEach((listener) => listener());
    },
  };
}
export type InboxFilterMemory = ReturnType<typeof createInboxFilterMemory>;
