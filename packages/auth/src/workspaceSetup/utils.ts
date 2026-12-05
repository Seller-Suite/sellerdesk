import {
  COUNTRIES,
  COUNTRY_DEFAULT_CURRENCY,
  CURRENCIES,
  type CountryCode,
  type CurrencyCode,
} from '@repo/contracts';

import {
  REGIONAL_INDICATOR_A,
  WORKSPACE_SETUP_ADDITIONAL_FIELDS,
  WORKSPACE_SETUP_DEFAULT_VALUES,
} from './constants';
import type {
  SelectOption,
  WorkspaceSetupError,
  WorkspaceSetupField,
  WorkspaceSetupValues,
} from './types';

/** Turns a two-letter country code into its flag emoji, such as IN into the Indian flag. */
export function toFlagEmoji(countryCode: string): string {
  return [...countryCode.toUpperCase()]
    .map((letter) => String.fromCodePoint(REGIONAL_INDICATOR_A + letter.charCodeAt(0) - 65))
    .join('');
}

/** Every country as a select option, with its flag in front of the name. */
export const COUNTRY_OPTIONS: readonly SelectOption[] = COUNTRIES.map(({ code, name }) => ({
  value: code,
  label: name,
  leading: toFlagEmoji(code),
}));

/** Every currency as a select option, labelled with its code and English name, for example "INR — Indian Rupee". */
export const CURRENCY_OPTIONS: readonly SelectOption[] = CURRENCIES.map(({ code, name }) => ({
  value: code,
  label: `${code} — ${name}`,
}));

/** Wraps plain category names as select options whose value is the label itself. */
export function toLabelOptions(labels: readonly string[]): SelectOption[] {
  return labels.map((label) => ({ value: label, label }));
}

/** Keeps the options whose label or value contains the query, ignoring case and surrounding spaces. */
export function filterOptions(options: readonly SelectOption[], query: string): SelectOption[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...options];
  return options.filter(
    ({ label, value }) => label.toLowerCase().includes(needle) || value.toLowerCase() === needle
  );
}

/** Reports whether the typed text matches an option exactly, ignoring case, so a custom entry is only offered for new text. */
export function hasExactOption(options: readonly SelectOption[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  return options.some(({ label }) => label.toLowerCase() === needle);
}

/** Reports whether any of the optional details carries a server error, so the collapsed section can open. */
export function hasAdditionalFieldError(error: WorkspaceSetupError): boolean {
  return WORKSPACE_SETUP_ADDITIONAL_FIELDS.some((field) => error.fields?.[field] !== undefined);
}

/** Lists the form fields a failed create put a message on, in a stable order. */
export function listFieldErrors(error: WorkspaceSetupError): [WorkspaceSetupField, string][] {
  return Object.entries(error.fields ?? {}).filter(
    (entry): entry is [WorkspaceSetupField, string] => typeof entry[1] === 'string'
  );
}

/** Finds the currency a country usually trades in, or undefined for a code that is not a known country. */
export function getDefaultCurrencyForCountry(countryCode: string): CurrencyCode | undefined {
  return Object.prototype.hasOwnProperty.call(COUNTRY_DEFAULT_CURRENCY, countryCode)
    ? COUNTRY_DEFAULT_CURRENCY[countryCode as CountryCode]
    : undefined;
}

/** Builds the starting form values; a known initial country brings its own currency, anything else keeps the launch market. */
export function buildSetupDefaultValues(initialCountry?: string): WorkspaceSetupValues {
  const currency = initialCountry ? getDefaultCurrencyForCountry(initialCountry) : undefined;
  if (initialCountry === undefined || currency === undefined) return WORKSPACE_SETUP_DEFAULT_VALUES;
  return { ...WORKSPACE_SETUP_DEFAULT_VALUES, country: initialCountry, currency };
}

/** Picks the row that starts highlighted: the custom row when offered, else an exact label match, else the first match. */
export function getDefaultActiveIndex(
  matches: readonly SelectOption[],
  typedText: string,
  canAddCustom: boolean
): number {
  if (canAddCustom) return 0;
  const exactIndex = matches.findIndex(
    ({ label }) => label.toLowerCase() === typedText.toLowerCase()
  );
  return Math.max(exactIndex, 0);
}

/** Moves the highlighted row one step up or down, wrapping at both ends; an empty list stays at zero. */
export function moveActiveIndex(current: number, step: 1 | -1, rowCount: number): number {
  if (rowCount === 0) return 0;
  return (current + step + rowCount) % rowCount;
}

/** Scrolls a web element into view when it exists and supports it; native nodes have no such method, so this does nothing there. */
export function scrollNodeIntoView(node: unknown): void {
  const scrollable = node as { scrollIntoView?: (options: { block: 'nearest' }) => void } | null;
  scrollable?.scrollIntoView?.({ block: 'nearest' });
}
