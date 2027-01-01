import type {
  AddCustomerTagInput,
  CustomerTag,
  CustomerTagActor,
  RemoveCustomerTagInput,
} from '@repo/contracts';

export type CustomerTagEditorPhase =
  'loading' | 'ready' | 'saving' | 'conflict' | 'uncertain' | 'refused' | 'saved';
export type CustomerTagAction =
  | { kind: 'add'; input: AddCustomerTagInput; label: string }
  | { kind: 'remove'; tagId: string; input: RemoveCustomerTagInput; label: string };
export type CustomerTagsEditorProps = {
  actor: CustomerTagActor;
  customerId: string;
  customerVersion: number;
  /** New unique visit whenever the host reloads the authoritative opening, including a no-op. */
  visitId: string;
  assigned: readonly CustomerTag[];
  suggestions: readonly CustomerTag[];
  assignedHasMore: boolean;
  suggestionsHasMore: boolean;
  phase: CustomerTagEditorPhase;
  canWrite: boolean;
  isCurrent: () => boolean;
  /** The host must own in-flight/uncertain state, fresh proof and authoritative post-mutation reload. */
  onSubmit: (action: CustomerTagAction) => void;
  onReload: () => void;
  onLoadMoreAssigned: () => void;
  onLoadMoreSuggestions: () => void;
};
