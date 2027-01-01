import { ApiError } from '@repo/api-client';
import type { WorkspaceSetupError } from '@repo/auth';
import { COUNTRIES, createWorkspaceInputSchema } from '@repo/contracts';
import { AccessibilityInfo, Platform } from 'react-native';

import {
  COUNTRY_BY_TIME_ZONE,
  CREATE_WORKSPACE_FALLBACK_MESSAGE,
  CREATE_WORKSPACE_MAX_RETRIES,
  CREATE_WORKSPACE_NETWORK_MESSAGE,
  WORKSPACE_SETUP_FIELDS,
} from './constants';
import type { OnboardingAccount } from './types';

/**
 * Decides whether a failed create is tried again: only network failures (fetch rejects with a TypeError)
 * and 5xx responses, a bounded number of times. Invalid response bodies and other errors are not retried.
 * It is safe because every attempt carries the same idempotency key.
 */
export function shouldRetryCreateWorkspace(failureCount: number, error: unknown) {
  if (failureCount >= CREATE_WORKSPACE_MAX_RETRIES) {
    return false;
  }
  if (error instanceof ApiError) {
    return error.status >= 500;
  }
  return error instanceof TypeError;
}

/** Reads the device timezone and returns it only when the API would accept it, so a quirky value never blocks setup. */
export function getDeviceTimezone(): string | undefined {
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return createWorkspaceInputSchema.shape.timezone.safeParse(timezone).success
      ? timezone
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the two-letter region out of a locale tag such as en-IN, or undefined when the tag has none or is malformed. */
export function getRegionFromLocale(localeTag: string): string | undefined {
  if (typeof Intl.Locale !== 'function') {
    // The region follows the language and optional script, before variants and extensions.
    return /^[a-z]{2,8}(?:-[a-z]{4})?-([a-z]{2}|[0-9]{3})(?=-|$)(?:-[a-z0-9]{1,8})*$/i
      .exec(localeTag)?.[1]
      ?.toUpperCase();
  }
  try {
    return new Intl.Locale(localeTag).region;
  } catch {
    return undefined;
  }
}

/**
 * Uses the device's geographic time zone as a country hint, then checks browser and device language regions.
 * Returns undefined when no setting carries a usable region, so the setup screen falls back to India.
 */
export function getDeviceCountry(): string | undefined {
  const knownCodes = new Set<string>(COUNTRIES.map(({ code }) => code));
  const browserLocales = typeof navigator === 'undefined' ? [] : (navigator.languages ?? []);
  let deviceLocale: string | undefined;
  try {
    const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const country = COUNTRY_BY_TIME_ZONE.get(timeZone);
    if (country && knownCodes.has(country)) return country;
    deviceLocale = locale;
  } catch {
    deviceLocale = undefined;
  }
  const candidates =
    deviceLocale === undefined ? browserLocales : [...browserLocales, deviceLocale];
  for (const localeTag of candidates) {
    const region = getRegionFromLocale(localeTag)?.toUpperCase();
    if (region !== undefined && knownCodes.has(region)) return region;
  }
  return undefined;
}

/** Turns a failed create into what the setup screen shows: field messages, a banner message and the network flag. */
export function toWorkspaceSetupError(error: unknown): WorkspaceSetupError {
  if (error instanceof TypeError) {
    return { message: CREATE_WORKSPACE_NETWORK_MESSAGE, isNetworkError: true };
  }
  if (!(error instanceof ApiError)) {
    return { message: CREATE_WORKSPACE_FALLBACK_MESSAGE };
  }
  const fields: NonNullable<WorkspaceSetupError['fields']> = {};
  for (const field of WORKSPACE_SETUP_FIELDS) {
    const message = error.fields?.[field];
    if (typeof message === 'string') fields[field] = message;
  }
  if (Object.keys(fields).length > 0) return { message: error.message, fields };
  return { message: error.status >= 500 ? CREATE_WORKSPACE_FALLBACK_MESSAGE : error.message };
}

/** Reports whether a ref target exposes a focus method, so web focus is only attempted on elements that can take it. */
function hasFocusMethod(target: unknown): target is { focus: () => void } {
  return (
    typeof target === 'object' &&
    target !== null &&
    'focus' in target &&
    typeof target.focus === 'function'
  );
}

/** Moves focus to a step heading on web; native cannot focus without a native tag, so it announces the step title instead. */
export function focusStepHeading(heading: unknown, title: string) {
  if (Platform.OS !== 'web') {
    AccessibilityInfo.announceForAccessibility(title);
    return;
  }
  if (hasFocusMethod(heading)) heading.focus();
}

/** Names the signed-in person for the onboarding account dialog: name and email together, whichever exists alone, or undefined when neither is known. */
export function formatOnboardingAccount(account: OnboardingAccount | undefined) {
  const name = account?.name?.trim();
  const email = account?.email?.trim();
  if (name && email && name !== email) return `${name} (${email})`;
  return name || email || undefined;
}
