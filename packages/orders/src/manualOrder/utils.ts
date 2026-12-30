import { ApiError } from '@repo/api-client';
import { customerPickerBodySchema, type CustomerPickerBody } from '@repo/contracts';

import type { OrderWorkspaceScope } from '../types';

import { CUSTOMER_PICKER_REQUIRED_PERMISSIONS, CUSTOMER_PICKER_STRINGS } from './constants';
import type {
  CustomerPickerAccessRefusal,
  CustomerPickerFailureKind,
  CustomerPickerItem,
  CustomerPickerState,
} from './types';

/** Whether the scope names a user and a workspace and holds every permission the search needs; otherwise nothing is requested. */
export function canUseCustomerPicker(scope: OrderWorkspaceScope): boolean {
  return (
    scope.userId.length > 0 &&
    scope.workspaceId.length > 0 &&
    CUSTOMER_PICKER_REQUIRED_PERMISSIONS.every((permission) =>
      scope.permissions.includes(permission)
    )
  );
}

/** The result of checking typed text before a search: the exact body to send, or no body when it is not valid. */
export type CustomerSearchBodyResult = { ok: true; body: CustomerPickerBody } | { ok: false };

/** Checks the typed text against the shared contract, so only a valid, trimmed search is ever sent. */
export function buildCustomerSearchBody(draft: string): CustomerSearchBodyResult {
  const parsed = customerPickerBodySchema.safeParse({ search: draft });
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false };
}

/** Starts a clean picker for one access scope: no text, no results, no selection. */
export function createInitialPickerState(scopeKey: string): CustomerPickerState {
  return { scopeKey, draft: '', phase: { kind: 'idle' }, selection: null, fieldError: null };
}

/** Maps a failed search to the recovery it allows; the status decides, and the server's own message is never used. */
export function classifyCustomerSearchFailure(error: unknown): CustomerPickerFailureKind {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
        return 'unauthorized';
      case 403:
        return 'forbidden';
      case 404:
        return 'notFound';
      case 422:
        return 'invalid';
      case 503:
        return 'gate';
      default:
        return 'unknown';
    }
  }
  return error instanceof TypeError ? 'network' : 'unknown';
}

/** Whether the failure means the member has no access to this lookup, so the search stays closed until the scope changes. */
export function isCustomerAccessRefusal(
  failure: CustomerPickerFailureKind
): failure is CustomerPickerAccessRefusal {
  return failure === 'unauthorized' || failure === 'forbidden' || failure === 'notFound';
}

/** Whether sending the same search again can succeed: only a lost or failed transfer qualifies. */
export function isCustomerSearchRetryable(failure: CustomerPickerFailureKind): boolean {
  return failure === 'network' || failure === 'unknown';
}

/** The sentence shown for a failure, written here so no server text reaches the screen. */
export function describeCustomerSearchFailure(failure: CustomerPickerFailureKind): string {
  switch (failure) {
    case 'unauthorized':
      return CUSTOMER_PICKER_STRINGS.signedOut;
    case 'forbidden':
      return CUSTOMER_PICKER_STRINGS.refused;
    case 'notFound':
      return CUSTOMER_PICKER_STRINGS.notFound;
    case 'gate':
      return CUSTOMER_PICKER_STRINGS.gate;
    case 'invalid':
      return CUSTOMER_PICKER_STRINGS.invalidSearchServer;
    case 'network':
      return CUSTOMER_PICKER_STRINGS.network;
    default:
      return CUSTOMER_PICKER_STRINGS.unknown;
  }
}

/** The masked phone line for a customer: only the last four digits, or a plain note when none is on file. */
export function formatMaskedPhone(phoneLast4: CustomerPickerItem['phoneLast4']): string {
  return phoneLast4 ? `Phone ending ${phoneLast4}` : CUSTOMER_PICKER_STRINGS.noPhone;
}
