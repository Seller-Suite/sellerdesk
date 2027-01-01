import type { InfiniteData } from '@tanstack/react-query';

import { INBOX_NATIVE_LIFECYCLE_PROVEN } from './constants';

/** Keeps the already-loaded tail only if the opaque first-page boundary still agrees with the old chain. */
export function reconcileFirstPage<Page extends { cursor: string | null }>(
  first: Page,
  previous: InfiniteData<Page, string | undefined> | undefined
): InfiniteData<Page, string | undefined> {
  // A changed boundary makes the old cursor chain unreliable; never splice mismatched pages or infer cursor ordering.
  if (
    !first.cursor ||
    !previous ||
    previous.pageParams[0] !== undefined ||
    previous.pageParams.length !== previous.pages.length ||
    previous.pages[0]?.cursor !== first.cursor ||
    previous.pageParams[1] !== first.cursor
  ) {
    return { pages: [first], pageParams: [undefined] };
  }
  return { pages: [first, ...previous.pages.slice(1)], pageParams: [...previous.pageParams] };
}

/** Reports whether the live Inbox lifecycle may be mounted: always on web, and on a device only once its proofs are proven. */
export function isInboxLifecycleAvailable(
  platform: string,
  nativeProven: boolean = INBOX_NATIVE_LIFECYCLE_PROVEN
): boolean {
  return platform === 'web' || nativeProven;
}

/** Builds the order-independent permission fingerprint the workspace selection proof carries for a workspace. */
export function getPermissionFingerprint(permissions: readonly string[]): string {
  return permissions.slice().sort().join(',');
}
