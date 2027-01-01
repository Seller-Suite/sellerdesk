import {
  countCodePoints,
  customerDirectoryDetailSchema,
  customerDirectoryListResponseSchema,
  type ChannelType,
} from '@repo/contracts';
import { AccessibilityInfo, Platform } from 'react-native';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';

import {
  CUSTOMER_DIRECTORY_PERMISSIONS,
  CUSTOMER_DIRECTORY_QUERY_KEY,
  CUSTOMER_SEARCH_MAX,
  CUSTOMER_SEARCH_MIN,
} from './constants';
import type {
  CustomerDetail,
  CustomerDirectoryScope,
  CustomerFailureKind,
  CustomerListPage,
} from './types';

/** True only when every permission the customer directory needs is present in the workspace. */
export function canReadCustomerDirectory(permissions: readonly string[]): boolean {
  return CUSTOMER_DIRECTORY_PERMISSIONS.every((permission) => permissions.includes(permission));
}

/** Trims a search term and returns it when its code-point length is within bounds and it has no control characters, else null. */
export function normalizeCustomerSearch(input: string): string | null {
  const search = input.trim();
  const length = countCodePoints(search);
  if (length < CUSTOMER_SEARCH_MIN || length > CUSTOMER_SEARCH_MAX) return null;
  return /[\u0000-\u001f\u007f]/u.test(search) ? null : search;
}

/**
 * Maps a thrown value to a safe failure kind without ever surfacing its message, which may hold personal data.
 * A 404 is treated as a refusal too: the server answers a missing customer and an unreadable workspace alike.
 */
export function classifyCustomerFailure(error: unknown): CustomerFailureKind {
  return isPrivateReadRefusal(error) ? 'forbidden' : 'failed';
}

/** The identity of one authenticated visit: user, session and its user, client, workspace and the exact permission set. */
export function customerScopeKey(scope: CustomerDirectoryScope) {
  return [
    CUSTOMER_DIRECTORY_QUERY_KEY,
    scope.userId,
    scope.sessionId,
    scope.sessionUserId,
    scope.clientRevision,
    scope.workspaceId,
    [...scope.permissions].sort().join(','),
    ...(scope.rootIdentityEpoch === undefined ? [] : [scope.rootIdentityEpoch]),
  ] as const;
}

/** Builds a new bounded page from the strict contract, or throws so unexpected data fails closed. */
export function parseCustomerListPage(page: unknown): CustomerListPage {
  return customerDirectoryListResponseSchema.parse(page);
}

/** Builds a new detail from the strict contract for exactly the requested customer, or throws. */
export function parseCustomerDetail(detail: unknown, customerId: string): CustomerDetail {
  const parsed = customerDirectoryDetailSchema.parse(detail);
  if (parsed.customerId !== customerId) throw new Error('Invalid customer detail response.');
  return parsed;
}

/** Merges loaded pages into one list in server order, dropping any repeated customer. */
export function mergeCustomerPages(pages: readonly CustomerListPage[]) {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.customerId) && seen.add(item.customerId));
}

/** Formats integer minor units in the given currency's precision. */
export function formatCustomerMoney(currency: string, minor: number): string {
  const formatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(minor / 10 ** digits);
}

/** Formats an ISO timestamp as a UTC calendar date so the result does not shift with the device zone. */
export function formatCustomerDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Shows only the last four digits of a phone number, or null when there is none. */
export function formatPhoneLast4(phoneLast4: string | null): string | null {
  return phoneLast4 ? `Phone ending ${phoneLast4}` : null;
}

/** Turns a server enum value such as partially_paid into a readable label. */
export function formatCustomerLabel(value: string): string {
  const label = value.replace(/_/g, ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Capitalised channel name for display. */
export function formatChannel(channel: ChannelType): string {
  return formatCustomerLabel(channel);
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

/** Moves focus to a target on web; native cannot focus without a native tag, so it announces the new pane instead. */
export function focusCustomerTarget(target: unknown, announcement: string) {
  if (Platform.OS !== 'web') {
    AccessibilityInfo.announceForAccessibility(announcement);
    return;
  }
  if (hasFocusMethod(target)) target.focus();
}

/** A directory visit cannot silently replace an already-attested member. Reopen the whole visit. */
export function createCustomerDirectoryFeatureActor() {
  let memberId: string | undefined;
  return {
    bind(next: string) {
      if (memberId !== undefined && memberId !== next) return false;
      memberId = next;
      return true;
    },
    isBound: (next: string) => memberId === next,
  };
}
export type CustomerDirectoryFeatureActor = ReturnType<typeof createCustomerDirectoryFeatureActor>;
