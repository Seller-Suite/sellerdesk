# Customer directory (read-only)

A seller's tenant-scoped customer list and customer profile, mounted at the Expo route `/customers`
(`src/app/(workspace)/customers.tsx`, via `customerDirectoryRoute.tsx`). The shell links to it; see
"Navigation" below.

## Data flow

```text
route  ->  createCustomerDirectoryReader (reader.ts)  ->  @repo/api-client  ->  Hono API  ->  Postgres
```

- **Contracts:** `@repo/contracts` `customerDirectory.ts` (strict Zod schemas, shared by server, client
  and this UI).
- **API:** `apps/api/src/modules/customers/` — `POST /api/workspaces/:workspaceId/customers/search`
  (list or explicit search, keyset cursor) and `GET /api/workspaces/:workspaceId/customers/:customerId`.
  There is no write route.
- **Client:** `listCustomerDirectory` and `getCustomerDirectoryDetail` in `@repo/api-client`.
- **Reader port:** `CustomerDirectoryReader` in `types.ts`; the UI never builds URLs.

## Permission policy

The directory requires the existing `inbox.read` permission, which `docs/unified-inbox/08` grants for
the "customer panel". No `customers.read` capability exists and none was added; the order-picker
endpoint (which needs `orders.read`, `orders.create` and `inbox.read`) is not used as a permission.
Order totals and recent orders are returned only when the caller's role also has the existing
`orders.read`; otherwise `orders` is `null` and the UI says order history is unavailable for the role.

The server never trusts the middleware claim alone. Each read re-checks, inside one read-only
repeatable-read transaction, that the member is active, belongs to the user, the workspace is active
and the live role still grants the permission. Any other result is 403; a customer that is missing,
erased or in another workspace is the same 404. Order data uses least authority: it needs the request's
`orders.read` claim AND the live stored role's `orders.read`, so a narrow claim cannot be widened by an
upgraded stored role, and a stale wide claim cannot outlive a downgrade.

## Privacy

- A list item is `customerId`, `displayName` and `phoneLast4`. A profile adds channel types, customer
  since, tag names and (with `orders.read`) order totals and the five latest orders. Email, full phone,
  address, notes and any customer-level outstanding balance are never returned.
- `totalOrders` counts all of the customer's orders; `totalSpentMinor` is the value of non-cancelled
  orders, not payments received. This is a product assumption to confirm.
- Search terms and cursors travel only in a POST body, never in a URL, and responses are
  `Cache-Control: private, no-store`. A query string is rejected. The cursor encodes the last row's
  name and id, so it is personal data: treat it like the search term and never log it. It is only a
  position (base64url of 16 id bytes plus the name's UTF-8 bytes, at most 662 characters, 700 allowed):
  encoding is not authorization, and every page query stays workspace-scoped and re-authorized.
- Name, tag and search limits count Unicode code points like the database's `char_length`, not UTF-16
  units, so a 120-emoji name is valid and 121 is not.
- Cached reads are keyed by user, session id, client revision, workspace, permission set and term, live
  in memory only (`gcTime: 0`, no retry) and are purged on refusal, outage or sign-out. Transport error
  messages are never shown.

## Behaviour

- The list loads on open (first page, stable name then id order); "Load more customers" follows the
  server cursor. A search runs only on an explicit submit (button or keyboard search). Clear returns to
  the full list.
- Narrow windows (under 1024 wide) show one pane at a time. The typed search text lives in the visit, not
  in the list pane, so opening and closing a profile keeps both the draft and the submitted term. Opening
  a profile moves web focus to its Back button, and closing it returns web focus to the row that opened it,
  or to the "Customers" heading when the list has not mounted that row (a virtualized list renders only the
  rows near the top first) or no longer contains the customer. Native announces "Customer profile" or
  "Customers" instead, because it cannot focus without a native tag. Wide windows keep both panes, so opening a profile does not move focus. Loading states are polite
  progress statuses.
- Private auth visit (same pattern as inventory and orders, `@/providers/usePrivateReadVisit`): the
  route reads only for a coherent identity, `authClient.useSession()` user id, session id and
  `session.userId` agreeing, a ready workspace selection, the API client and the permission set.
  A pending, refetching or errored session, a pending selection, a missing or disagreeing session identity, or a missing
  workspace shows loading (or the no-workspace / no-permission notice once ready) and reads nothing.
- A 401, 403 or 404 on any request, including a later page, a search, a profile read or a read for a
  retired search or profile whose result arrives late, latches the visit: the whole directory is
  replaced with a refusal (no retry), cached customer reads are purged, further reads stop and
  `onAccessLost` fires once, invalidating the workspaces query so authorization is refetched. A detail
  404 is not treated as object-only: the same route answers 404 for a workspace the user can no longer
  read, so the status alone does not prove only the customer is gone. The latch survives a temporary
  readiness outage and ends only when the visit identity changes.
- The directory remounts when the user, session, client, workspace or permission set changes, so an old
  identity's list, selection and profile never carry over, and a late result or refusal from a retired
  visit, and any callback a native list retained, are ignored.
- A response with an unknown field, a malformed item, too many items or a profile for a different
  customer is treated as a failure.

## Erasure impact review on the profile

An open profile shows the counts-only `CustomerErasureImpactReview` from `@repo/orders` (the reviewed
service, client and panel; nothing of it is reimplemented here) beneath the profile fields, only to a
member who holds exactly `customers.erase`. Without it nothing is shown and nothing is read.
`customerErasureReview.tsx` owns the integration; `customerDirectoryScreen.tsx` mounts it.

- **Identity.** The target is built from the directory's coherent scope: user id, session id, the actual
  `session.userId` (the scope now carries it, and it is part of the visit key), API client revision,
  workspace, permission set and the profile's customer id, plus the directory's readiness. The
  workspace list exposes no membership id or role, so "member" here is the permission set of the active
  membership in the selected workspace.
- **Opening.** Every time a profile is opened (a row pressed, the same one again included) the review is
  remounted, so each opening has its own reads, generation and Refresh handler. It is mounted only while
  the profile query is successful, not fetching, and answers for exactly the selected customer. A
  re-read in flight, a transient failure, a pending or refused profile, or an answer for another customer
  unmounts it at once (counts are never kept from a previously loaded profile), and a fresh read starts
  only when a successful current profile returns.
- **One latch.** The directory's `usePrivateReadVisit` is passed as `authorizationVisit`, so a refusal
  (401, 403 or 404) on the review replaces the whole directory with the refusal and refreshes
  authorization once; a refusal the directory took first removes the counts at once. The review is not
  given `onAccessLost`, because the shared latch already notifies the host once.
- **Retirement.** The review sees the shared visit through a gate bound to its own mount. A profile
  switch, back, new search, loss of readiness or a new identity retires the opening; from then on its
  late answer is dropped, its late refusal does not latch the directory or refresh authorization (the
  next live read would be refused itself if access were truly lost), and a Refresh handler it handed out
  does nothing. This differs on purpose from the directory's own list and profile reads, whose late
  refusals still latch. The package alone does not give this: it calls the host visit's `refuse` even
  after it unmounted, which is why the gate exists (see the mutation-sensitive tests).
- **Nothing kept.** `gcTime: 0`, `staleTime: 0`, no retry, `cache: 'no-store'` in the client, and the
  entries are removed on close, refusal and retirement.
- **What it shows.** Counts, "Erasure cannot be run from SellerSet yet", whether order history blocks
  erasure, and that the legal retention period for financial records is unconfirmed. No erase action,
  no retention assumption and no personal data beyond the profile fields the directory already shows.

Covered by `__tests__/customers/customerErasureReview.test.tsx` (the mounted route at a 1280 and a 750
wide window over a synthetic typed transport).

**Composition with the narrow list/profile focus and draft behaviour.** The counts panel sits inside the
profile pane, after the profile card, so it never takes, moves or announces focus: web focus still goes
to Back on a narrow open and to the opened row on close, native still announces the pane once, and the
held search draft and submitted search are untouched and never sent to the counts read. A new search,
Back, a lost readiness, a new identity or a lost `customers.erase` closes the pane and the panel together.
`__tests__/customers/customerProfileComposition.test.tsx` covers this at 320, 390 and 1280 wide with
synthetic transport only; it does not exercise a physical browser or device.

## Navigation

The shell's `customers` module (`src/shell/constants.ts`) is built with `href: '/customers'`, and the
workspace stack registers the `customers` screen. The sidebar row (wide web) and the Customers tab
(below the laptop width) navigate to the route and are selected while it is open. The row and tab stay
visible for every member: the route itself refuses a workspace without the customer visibility
permission and reads nothing. Covered by `__tests__/shell/customersNavigation.test.tsx`.
