import type {
  ADDRESS_REQUIRED_FULFILMENT_METHODS,
  AddressSnapshot,
  FulfilmentMethod,
} from '@repo/contracts';
import type { KeyboardTypeOptions, TextInputProps } from 'react-native';

import type { OrderWorkspaceScope } from '../types';

/** One shipping address field, named exactly as the shared address schema names it. */
export type AddressFieldName = keyof AddressSnapshot;

/** What the seller has typed for the address; every field is text, so a half-typed address is representable. */
export type AddressDraft = Record<AddressFieldName, string>;

/** A method whose goods travel to the customer, so the order carries a shipping address. */
export type AddressRequiredMethod = (typeof ADDRESS_REQUIRED_FULFILMENT_METHODS)[number];

/** A method handed over in person, so the order carries no shipping address. */
export type AddressFreeMethod = Exclude<FulfilmentMethod, AddressRequiredMethod>;

/** Local editor scope, including access and a fresh opaque UI visit key on each form opening. */
export type FulfilmentScope = OrderWorkspaceScope & {
  customerId: string | null;
  draftSessionKey: string;
};

/** The controlled draft: the chosen method, and an address only while the method takes one. */
export type FulfilmentDraft = { scopeKey: string } & (
  | { method: AddressRequiredMethod; address: AddressDraft }
  | { method: AddressFreeMethod; address: null }
);

/** Messages by address field. */
export type FulfilmentFieldErrors = Partial<Record<AddressFieldName, string>>;

/** The two create-order fields this draft owns, in the shape the shared create schema accepts. */
export type FulfilmentInput = {
  fulfilmentMethod: FulfilmentMethod;
  shippingAddress?: AddressSnapshot;
};

/** The outcome of checking a draft: the input to send, or what to fix. */
export type FulfilmentValidation =
  | { ok: true; value: FulfilmentInput }
  | { ok: false; errors: FulfilmentFieldErrors; formError: string | null };

/** How one address field is labelled and typed; whether it is required comes from the shared address schema. */
export type AddressFieldConfig = {
  name: AddressFieldName;
  label: string;
  hint?: string;
  maxLength?: number;
  keyboardType: KeyboardTypeOptions;
  autoCapitalize: NonNullable<TextInputProps['autoCapitalize']>;
};
