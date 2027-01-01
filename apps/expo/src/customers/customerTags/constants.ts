import type { CustomerTagEditorPhase } from './types';

export const TAG_EDITOR_MESSAGES: Record<Exclude<CustomerTagEditorPhase, 'ready'>, string> = {
  loading: 'Loading customer tags.',
  saving: 'Saving tag changes.',
  conflict: 'Customer details changed. Reload current tags before editing again.',
  uncertain: 'The outcome could not be verified. Reload current tags; no automatic retry.',
  refused: 'Customer tags are unavailable.',
  saved: 'Reload current tags to continue.',
};
