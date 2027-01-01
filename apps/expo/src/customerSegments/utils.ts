import {
  countCodePoints,
  customerSegmentSearchResponseSchema,
  customerSegmentTagsResponseSchema,
  type CustomerSegmentMember,
  type CustomerSegmentTagOption,
} from '@repo/contracts';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';

import {
  CUSTOMER_SEGMENT_PERMISSIONS,
  CUSTOMER_SEGMENT_QUERY_KEY,
  CUSTOMER_SEGMENT_SEARCH_MAX,
  CUSTOMER_SEGMENT_SEARCH_MIN,
} from './constants';
import type {
  CustomerSegmentFailureKind,
  CustomerSegmentMembersPage,
  CustomerSegmentScope,
  CustomerSegmentTagPage,
} from './types';

/** Thrown inside a read whose tag and search filter was superseded; it is never rendered and never a refusal. */
export class StaleSegmentRead extends Error {
  constructor() {
    super('Superseded segment read.');
    this.name = 'StaleSegmentRead';
  }
}

/** True only when every permission the segment reads need is present in the workspace. */
export function canReadCustomerSegments(permissions: readonly string[]): boolean {
  return CUSTOMER_SEGMENT_PERMISSIONS.every((permission) => permissions.includes(permission));
}

/** Trims a search term and returns it when its code-point length is within bounds and it has no control characters, else null. */
export function normalizeSegmentSearch(input: string): string | null {
  const search = input.trim();
  const length = countCodePoints(search);
  if (length < CUSTOMER_SEGMENT_SEARCH_MIN || length > CUSTOMER_SEGMENT_SEARCH_MAX) return null;
  return /[\u0000-\u001f\u007f]/u.test(search) ? null : search;
}

/**
 * Maps a thrown value to a safe failure kind without ever surfacing its message, which may hold personal data.
 * A 404 is treated as a refusal too: the server answers a missing tag and an unreadable workspace alike.
 */
export function classifySegmentFailure(error: unknown): CustomerSegmentFailureKind {
  return isPrivateReadRefusal(error) ? 'forbidden' : 'failed';
}

/** The identity of one authenticated visit: user, session, client, workspace and the exact permission set. */
export function customerSegmentScopeKey(scope: CustomerSegmentScope) {
  return [
    CUSTOMER_SEGMENT_QUERY_KEY,
    scope.userId,
    scope.sessionId,
    scope.clientRevision,
    scope.workspaceId,
    [...scope.permissions].sort().join(','),
    scope.memberId,
  ] as const;
}

/** Builds a new bounded tag page from the strict contract, or throws so unexpected data fails closed. */
export function parseSegmentTagsPage(page: unknown): CustomerSegmentTagPage {
  return customerSegmentTagsResponseSchema.parse(page);
}

/**
 * Builds a new members page from the strict contract for exactly the requested tag, or throws. A page whose tag id
 * differs from the selected one is a failure, so another tag's members are never shown under this tag.
 */
export function parseSegmentMembersPage(page: unknown, tagId: string): CustomerSegmentMembersPage {
  const parsed = customerSegmentSearchResponseSchema.parse(page);
  if (parsed.tag.tagId !== tagId) throw new Error('Invalid segment members response.');
  return parsed;
}

/** Merges loaded tag pages into one list in server order, dropping any repeated tag. */
export function mergeSegmentTagPages(
  pages: readonly CustomerSegmentTagPage[]
): CustomerSegmentTagOption[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.tagId) && seen.add(item.tagId));
}

/** Merges loaded member pages into one list in server order, dropping any repeated customer. */
export function mergeSegmentMemberPages(
  pages: readonly CustomerSegmentMembersPage[]
): CustomerSegmentMember[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.customerId) && seen.add(item.customerId));
}

/** Formats an exact customer count with digit grouping and the singular or plural noun. */
export function formatSegmentCount(count: number): string {
  return `${new Intl.NumberFormat('en-IN').format(count)} ${count === 1 ? 'customer' : 'customers'}`;
}

/** Shows only the last four digits of a phone number, or null when there is none. */
export function formatSegmentPhoneLast4(phoneLast4: string | null): string | null {
  return phoneLast4 ? `Phone ending ${phoneLast4}` : null;
}
