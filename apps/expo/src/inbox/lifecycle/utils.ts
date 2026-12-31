import type { InfiniteData } from '@tanstack/react-query';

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
