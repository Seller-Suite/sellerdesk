# Customer segments (read-only, staged)

Lists the workspace's existing tags with exact current-customer counts, and the customers who carry one
selected tag, optionally narrowed by the directory's explicit search. A segment is exactly that and nothing
more: no tag combinations, no stored segment, no export, no campaign, no balances, no order totals.

## Data flow

```text
CustomerSegmentsRoute (client prop) -> createCustomerSegmentReader (reader.ts) -> @repo/api-client -> Hono API
```

- **Contracts:** `@repo/contracts` `customerSegmentation.ts` (strict Zod schemas for the server, client and UI).
- **API:** `apps/api/src/modules/customerSegments/`, `POST .../customer-segments/tags` and
  `POST .../customer-segments/search`. Tag ids, search text and cursors travel only in the POST body.
- **Client:** `listCustomerSegmentTags` and `searchCustomerSegment` in `@repo/api-client`.
- **Reader port:** `CustomerSegmentReader` in `types.ts`; the UI never builds URLs.

## Permission

The existing `inbox.read` permission only, which the server also requires. No segmentation permission is
invented. Without it the route fails closed with a refusal notice and reads nothing.

## Behaviour

- Tags load on open, a page at a time, with exact `customerCount`. Picking a tag loads its members with the
  server's `matchingCount`; the UI never derives a count from loaded rows.
- The search runs only on an explicit submit (3 to 120 code points). Changing the tag drops the applied
  search and the cursor, so the member list restarts, and the search form is remounted empty for the new
  tag. Every tag or search change takes the next monotonic filter generation (part of the query key, also for
  A, B, A). A read checks it before and after the request: a superseded filter reads nothing and its success is
  discarded, but a late 401, 403 or 404 from the same authentication still latches the visit. The tags read
  gets the same visit and abort checks before and after the request. Select, back, search, retry and load more
  all require the exact filter generation of the render that created them, so a callback retained across a
  change, or called repeatedly from one render before React re-renders (same-tick A, B, A), does nothing past
  its first effect. Form submit and clear after newer typing do nothing either. A response for another tag is rejected, and stale
  responses are never rendered.
- Narrow screens show the tag picker, then the members with a "Back to tags" control. Wide screens
  (1024 px and up) show both panes side by side.
- Any 401, 403 or 404 on a tag or member read latches the visit: the view is replaced by a refusal, cached
  reads are purged, no further reads happen, and `onAccessLost` refreshes the workspace authorization once.
  A missing tag also returns 404, so a deleted tag closes the visit (see open questions).
- The visit is keyed by user, session, transport revision, workspace and permission set. Reads are held in
  memory only (`gcTime: 0`, no retry).

## Integration notes (not done here)

- **Not mounted.** There is no file under `src/app`, no navigation entry and no shell change. The route is
  reachable only once an integration step adds a route file.
- **API router is not mounted.** `createCustomerSegmentRoutes` is not wired into `apps/api/src/app.ts`,
  `types.ts` or `index.ts`, so the Hono `AppType` excludes it and the client is typed by the shared Zod
  contracts instead of Hono RPC. Mounting is a separate step, after which the client can move to RPC.
- **Real-Postgres HTTP suite.** `apps/api/__tests__/db/customerSegments.test.ts` (12 tests) passed once against
  a private loopback Postgres (`TEST_DATABASE_URL`). It must also pass in CI before the API router is mounted.
- **Transport is a prop.** The app provides only the Hono `ApiClient`, which exposes no base URL or fetch.
  The integration step must build a `CustomerSegmentClient` with `createCustomerSegmentClient(baseUrl, { auth })`,
  using the same session transport as `createApiClient` in `src/app/_layout.tsx`, and pass it to the route.
- `useCurrentRenderCheck` and the client revision helper are copied from `src/customers/`, which is left
  untouched. Hoisting them into `src/providers/` would remove the duplication.

## Open questions

- Should a tag that disappears during a visit close the whole view (current behaviour, same rule as the
  directory), or show a softer "tag no longer exists" state? The server cannot tell a missing tag from an
  unreadable workspace, so any change needs a product decision.

## Tests

`__tests__/customerSegments/` mirrors this folder, with synthetic data from `__tests__/utils/customerSegmentFixtures.ts`.
