import {
  DEFAULT_FULFILMENT_METHOD,
  addressSnapshotSchema,
  fulfilmentMethodNeedsAddress,
  type FulfilmentMethod,
} from '@repo/contracts';

import { ADDRESS_ERROR_MESSAGES, ADDRESS_FIELDS, FULFILMENT_STRINGS } from './constants';
import type {
  AddressDraft,
  AddressFieldConfig,
  AddressFieldName,
  AddressRequiredMethod,
  FulfilmentDraft,
  FulfilmentFieldErrors,
  FulfilmentScope,
  FulfilmentValidation,
} from './types';

/** Tells whether the method takes an address, narrowing the type so the draft's address can be used safely. */
function isAddressRequiredMethod(method: FulfilmentMethod): method is AddressRequiredMethod {
  return fulfilmentMethodNeedsAddress(method);
}

/** Tells whether the shared address schema requires this field. */
export function isAddressFieldRequired(field: AddressFieldName): boolean {
  return !addressSnapshotSchema.shape[field].isOptional();
}

/** Names the local visit and access scope; permission order does not change its meaning. */
export function buildFulfilmentScopeKey(scope: FulfilmentScope): string {
  return JSON.stringify([
    scope.userId,
    scope.workspaceId,
    [...new Set(scope.permissions)].sort(),
    scope.customerId,
    scope.draftSessionKey,
  ]);
}

/** A local draft cannot accept edits or project data without an identified, permitted editor visit. */
export function canEditFulfilmentScope(scope: FulfilmentScope): boolean {
  return (
    scope.userId.trim().length > 0 &&
    scope.workspaceId.trim().length > 0 &&
    scope.draftSessionKey.trim().length > 0 &&
    scope.permissions.includes('orders.create')
  );
}

/** Builds an address with every field empty; nothing is prefilled, not even the country. */
export function createEmptyAddressDraft(): AddressDraft {
  return {
    recipientName: '',
    phone: '',
    line1: '',
    line2: '',
    city: '',
    state: '',
    postalCode: '',
    country: '',
  };
}

/** Starts a draft for the scope: the given method (courier by default) and an empty address when that method takes one. */
export function createFulfilmentDraft(
  scope: FulfilmentScope,
  method: FulfilmentMethod = DEFAULT_FULFILMENT_METHOD
): FulfilmentDraft {
  const scopeKey = buildFulfilmentScopeKey(scope);
  return isAddressRequiredMethod(method)
    ? { scopeKey, method, address: createEmptyAddressDraft() }
    : { scopeKey, method, address: null };
}

/** Returns the draft when it belongs to the scope; otherwise a fresh draft with the same method and no address text. */
export function reconcileFulfilmentDraft(
  draft: FulfilmentDraft,
  scope: FulfilmentScope
): FulfilmentDraft {
  return draft.scopeKey === buildFulfilmentScopeKey(scope)
    ? draft
    : createFulfilmentDraft(scope, draft.method);
}

/** Switches the method. Moving to a method without an address discards the typed address, and moving back starts empty; moving between two address methods keeps it. */
export function selectFulfilmentMethod(
  draft: FulfilmentDraft,
  scope: FulfilmentScope,
  method: FulfilmentMethod
): FulfilmentDraft {
  const current = reconcileFulfilmentDraft(draft, scope);
  if (!canEditFulfilmentScope(scope) || current.method === method) {
    return current;
  }
  if (isAddressRequiredMethod(method)) {
    return {
      scopeKey: current.scopeKey,
      method,
      address: current.address ?? createEmptyAddressDraft(),
    };
  }
  return { scopeKey: current.scopeKey, method, address: null };
}

/** Applies edits only to matching, permitted drafts; stale field text must never enter a new scope. */
export function setFulfilmentAddressField(
  draft: FulfilmentDraft,
  scope: FulfilmentScope,
  field: AddressFieldName,
  value: string
): FulfilmentDraft {
  const current = reconcileFulfilmentDraft(draft, scope);
  if (current !== draft || !canEditFulfilmentScope(scope) || current.address === null) {
    return current;
  }
  const nextValue = field === 'country' ? value.toUpperCase() : value;
  return { ...current, address: { ...current.address, [field]: nextValue } };
}

/** Trims every field and leaves out an empty line 2, because the shared schema takes line 2 absent but not blank. */
function buildAddressCandidate(address: AddressDraft) {
  const { line2, ...rest } = address;
  const trimmedRest = Object.fromEntries(
    Object.entries(rest).map(([field, value]) => [field, value.trim()])
  );
  const trimmedLine2 = line2.trim();
  return trimmedLine2 ? { ...trimmedRest, line2: trimmedLine2 } : trimmedRest;
}

/** Picks the message for an address field that failed the shared schema: missing, or broken its own rule. */
function describeFieldFailure(config: AddressFieldConfig, value: string): string {
  if (!value) {
    return ADDRESS_ERROR_MESSAGES.required(config.label);
  }
  if (config.name === 'phone') {
    return ADDRESS_ERROR_MESSAGES.phone;
  }
  if (config.name === 'country') {
    return ADDRESS_ERROR_MESSAGES.country;
  }
  if (config.maxLength !== undefined && value.length > config.maxLength) {
    return ADDRESS_ERROR_MESSAGES.tooLong(config.label, config.maxLength);
  }
  return config.name === 'postalCode'
    ? ADDRESS_ERROR_MESSAGES.indiaPostalCode
    : ADDRESS_ERROR_MESSAGES.invalid(config.label);
}

/** Checks a draft against the shared contract; a draft from another scope is refused, and only a schema-parsed address is projected. */
export function validateFulfilmentDraft(
  draft: FulfilmentDraft,
  scope: FulfilmentScope
): FulfilmentValidation {
  if (draft.scopeKey !== buildFulfilmentScopeKey(scope)) {
    return { ok: false, errors: {}, formError: FULFILMENT_STRINGS.staleScope };
  }
  if (!canEditFulfilmentScope(scope)) {
    return { ok: false, errors: {}, formError: FULFILMENT_STRINGS.forbidden };
  }
  if (draft.address === null) {
    return { ok: true, value: { fulfilmentMethod: draft.method } };
  }
  const candidate = buildAddressCandidate(draft.address);
  const parsed = addressSnapshotSchema.safeParse(candidate);
  if (parsed.success) {
    return { ok: true, value: { fulfilmentMethod: draft.method, shippingAddress: parsed.data } };
  }
  const errors: FulfilmentFieldErrors = {};
  for (const config of ADDRESS_FIELDS) {
    if (parsed.error.issues.some((issue) => issue.path[0] === config.name)) {
      errors[config.name] = describeFieldFailure(config, draft.address[config.name].trim());
    }
  }
  return { ok: false, errors, formError: null };
}
