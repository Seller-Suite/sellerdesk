import type { CustomerPickerResponse } from '@repo/contracts';

/** One customer the search returned: an id, a display name and the last four phone digits only. */
export type CustomerPickerItem = CustomerPickerResponse['items'][number];

/** What the seller chose: a saved customer (kept as the masked item) or an order for no saved customer. */
export type CustomerPickerSelection =
  { kind: 'customer'; customer: CustomerPickerItem } | { kind: 'guest' };

/** Actual server access refusals which close the parent draft visit. */
export type CustomerPickerAccessRefusal = 'unauthorized' | 'forbidden' | 'notFound';

/** Why a search failed, reduced to the recovery the screen offers for it. */
export type CustomerPickerFailureKind =
  'invalid' | 'unauthorized' | 'forbidden' | 'notFound' | 'gate' | 'network' | 'unknown';

/** Where one search stands; results exist only in the success phase and are replaced as a whole. */
export type CustomerPickerPhase =
  | { kind: 'idle' }
  | { kind: 'loading'; search: string }
  | { kind: 'success'; search: string; items: readonly CustomerPickerItem[]; hasMore: boolean }
  | { kind: 'failed'; search: string; failure: CustomerPickerFailureKind };

/** Everything the picker holds, tagged with the access scope it belongs to so another scope never sees it. */
export type CustomerPickerState = {
  scopeKey: string;
  draft: string;
  phase: CustomerPickerPhase;
  selection: CustomerPickerSelection | null;
  /** A message for the search box itself, set when the typed text cannot be sent. */
  fieldError: string | null;
};
