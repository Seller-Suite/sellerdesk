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

An open profile may show the counts-only `CustomerErasureImpactReview` from `@repo/orders` beneath the profile fields, only with the existing `customers.erase` permission and an exact current canonical member, root/selection, focused foreground profile and positive connection. Without proof no private count is requested or shown; the ordinary directory and its truthful baseline remain unchanged.

- **Authority.** `customerDirectoryFeaturesHost.tsx` already proves the actual member for profile/tags/notes. Erasure shares that exact registration rather than making another capability read. `customerErasureReview.tsx` passes the member, original scoped client and monotonic proof to the package. The actual app never falls back to the legacy GET. Its body-only, no-store actor-bound read posts the expected member ID, not an erasure action. The server rechecks current session, member, role, workspace and exact customer against the existing counts-only projection.
- **Opening.** Every selected-profile opening, re-read, Back/search, root/selection/focus or foreground/connectivity transition retires its prior registration. A held native credential must pass the same original per-read proof after the asynchronous lookup. The count response and a retained Refresh are admitted only while the exact profile cache and original actor remain current. Web needs actual visible focused document; native needs positive reachability plus active AppState. No guessed connectivity.
- **Refusal.** The directory owns its existing conservative shared 401/403/404 latch. A genuine late denial may refuse the still-owned original semantic actor through a temporary readiness/other-profile gap, but never the successor after a settled account or committed selection/grant ABA. No retired body is decoded or shown. The counts-only contract cannot disambiguate a customer 404 from an inaccessible workspace, so no narrower policy is invented.
- **Nothing kept.** No retry, zero GC/stale time, no-store, exact cancellation and synchronous private-cache purge when retired. The inactive actor-proof reader uses no private-shaped query key. The only rendered values are counts and whether retained order history blocks erasure; execution remains `not_supported`, financial retention remains `unresolved`. No erase, data redaction, export, consent or legal policy.
- **Composition.** The panel remains after the profile card and before additional customer details, takes no focus and does not change search or recent-order navigation. Tests cover actual default route in synthetic web/iOS/Android, wide/narrow profile composition, absence of proof, held cookies, stale callbacks, same-tick ABA and refusal; no physical device or real customer data is used.

## Navigation

The shell's `customers` module (`src/shell/constants.ts`) is built with `href: '/customers'`, and the
workspace stack registers the `customers` screen. The sidebar row (wide web) and the Customers tab
(below the laptop width) navigate to the route and are selected while it is open. The row and tab stay
visible for every member: the route itself refuses a workspace without the customer visibility
permission and reads nothing. Covered by `__tests__/shell/customersNavigation.test.tsx`.

## Staged selected-profile metadata writes

`StagedCustomerDirectoryRoute` provides the actual directory's controlled profile editor and tag association flow only when an explicit, positive, monotonic staged admission is supplied. The ordinary app route supplies nothing, remains read-only and performs no write-only suggestion read. This is a testable composition, not a production gate or new authorization. The real server independently rechecks its existing write gate, actor, permissions, target and customer version.

- The root/session/selection/current profile and exact member proof, positive connection, foreground, focus and staged-admission generations must all remain current at dispatch and after native credential acquisition. A retired opening cannot revive through ABA.
- Only display name/location metadata and seller-confirmed tag links/additions/removals are supported. No identity, phone, email, notes mutation, global tag deletion or rename, balances or erasure policy.
- The profile and assigned tags must have the same canonical customer version. The shared local claim serializes writes and paging; conflicts, malformed/uncertain results and successful writes require a fresh read. The explicit reload retires old editors and refreshes actual directory detail/list before opening a fresh actor-bound revision. The old patch/review is never automatically replayed. A no-op is not a historical receipt.
- Synthetic actual mounted route tests exercise the staged path; there is no production enablement, live data or physical-device claim.
