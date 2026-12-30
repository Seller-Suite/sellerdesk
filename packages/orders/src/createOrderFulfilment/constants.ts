import {
  ADDRESS_NAME_MAX_LENGTH,
  ADDRESS_PART_MAX_LENGTH,
  FULFILMENT_ADDRESS_MESSAGES,
  FULFILMENT_METHODS,
  ORDER_TEXT_MAX_LENGTH,
  POSTAL_CODE_MAX_LENGTH,
  type FulfilmentMethod,
} from '@repo/contracts';
import type { AddressFieldConfig, AddressFieldName } from './types';

/** The methods in the order the seller picks from, taken from the contract so none can be added or lost here. */
export const FULFILMENT_METHOD_OPTIONS: readonly FulfilmentMethod[] = FULFILMENT_METHODS;

/** Labels of the fulfilment methods, as the seller reads them. */
export const FULFILMENT_METHOD_LABELS: Record<FulfilmentMethod, string> = {
  courier: 'Courier',
  local_delivery: 'Local delivery',
  pickup: 'Pickup',
  counter: 'Counter',
};

/** One line on each method saying only what it means for the address. */
export const FULFILMENT_METHOD_NOTES: Record<FulfilmentMethod, string> = {
  courier: 'Needs a delivery address.',
  local_delivery: 'Needs a delivery address.',
  pickup: 'No delivery address.',
  counter: 'No delivery address.',
};

/** Copy for the fulfilment section. */
export const FULFILMENT_STRINGS = {
  methodLabel: 'Fulfilment method',
  addressTitle: 'Delivery address',
  addressNote: "Type the customer's delivery address. It is saved only on this order.",
  noAddressNote: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED,
  staleScope: 'The order draft or access changed, so the delivery address was cleared.',
  forbidden: 'You don’t have permission to create orders.',
} as const;

/** Test identifiers of the fulfilment section. */
export const FULFILMENT_TEST_IDS = {
  section: 'order-fulfilment',
  methodGroup: 'order-fulfilment-method',
  addressGroup: 'order-fulfilment-address',
  noAddress: 'order-fulfilment-no-address',
  method: (method: FulfilmentMethod) => `order-fulfilment-method-${method}`,
  field: (field: AddressFieldName) => `order-fulfilment-${field}`,
} as const;

/** The address fields in the order they are shown. */
export const ADDRESS_FIELDS: readonly AddressFieldConfig[] = [
  {
    name: 'recipientName',
    label: 'Recipient name',
    maxLength: ADDRESS_NAME_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'words',
  },
  {
    name: 'phone',
    label: 'Recipient phone',
    hint: 'With country code, for example +919876543210',
    keyboardType: 'phone-pad',
    autoCapitalize: 'none',
  },
  {
    name: 'line1',
    label: 'Address line 1',
    maxLength: ORDER_TEXT_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'sentences',
  },
  {
    name: 'line2',
    label: 'Address line 2',
    maxLength: ORDER_TEXT_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'sentences',
  },
  {
    name: 'city',
    label: 'City',
    maxLength: ADDRESS_PART_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'words',
  },
  {
    name: 'state',
    label: 'State',
    maxLength: ADDRESS_PART_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'words',
  },
  {
    name: 'postalCode',
    label: 'PIN or postal code',
    maxLength: POSTAL_CODE_MAX_LENGTH,
    keyboardType: 'default',
    autoCapitalize: 'characters',
  },
  {
    name: 'country',
    label: 'Country code',
    hint: 'Two letters, for example IN',
    maxLength: 2,
    keyboardType: 'default',
    autoCapitalize: 'characters',
  },
];

/** Messages for address fields that fail the shared schema, by the way they fail. */
export const ADDRESS_ERROR_MESSAGES = {
  required: (label: string) => `${label} is required.`,
  tooLong: (label: string, maxLength: number) => `${label} can be at most ${maxLength} characters.`,
  phone: 'Use the international format, for example +919876543210.',
  country: 'Use a two-letter country code in capitals, for example IN.',
  indiaPostalCode: 'Indian addresses need a six-digit PIN code.',
  invalid: (label: string) => `Check ${label.toLowerCase()}.`,
} as const;
