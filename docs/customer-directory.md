# Customer directory (read-only API and route)

Status: implemented as a read-only slice. Source of truth for the UI is `apps/expo/src/customers/README.md`.

## Decision: permission

The directory reuses the existing **`inbox.read`** permission. `docs/unified-inbox/08-roles-and-permissions.md`
grants `inbox.read` for "list, thread, counts, customer panel, attachments" to every workspace role, and
`docs/order-management/04-order-search.md` already calls it "the existing customer visibility permission
(no `customers.read` exists)". A new capability would broaden nothing and split one policy in two, so none
was added.

- Order totals and the five latest orders are included only when the request's claimed permissions
  include `orders.read` **and** the caller's live stored role also has it (the intersection, least
  authority); otherwise the profile has `orders: null`.
- The order-picker endpoint (`POST …/order-customers/search`, which needs `orders.read`, `orders.create`
  and `inbox.read`, and is off until order creation is enabled) is not used and is not a permission.
- If a narrower capability is wanted later (for example to hide customers from a role that can read the
  inbox), add `customers.read` to `@repo/contracts` `PERMISSIONS` and grant it by default to the roles
  that hold `inbox.read` today, then change `CUSTOMER_DIRECTORY_READ_PERMISSION` in
  `apps/api/src/modules/customers/constants.ts` and `CUSTOMER_DIRECTORY_PERMISSIONS` in the Expo module.

## API

| Method and path                                          | Purpose                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------- |
| `POST /api/workspaces/:workspaceId/customers/search`     | Body `{ search?, cursor? }`. Stable name-then-id keyset page of 20.  |
| `GET /api/workspaces/:workspaceId/customers/:customerId` | One masked profile. Missing, erased or other-tenant ids are all 404. |

Both are authenticated, workspace-scoped, `Cache-Control: private, no-store`, reject any query string
and have no write counterpart. Search, name and tag limits count Unicode code points (as the database's
`char_length` does). The cursor is base64url of 16 id bytes plus the last name's UTF-8 bytes (at most
662 characters; 700 are accepted). It is only a position, not authorization. Each read re-checks the live member, user, workspace status and role
inside one read-only repeatable-read transaction, so a stale middleware claim cannot read.

Note for central reconciliation: `docs/unified-inbox/01-architecture.md` lists customer routes under
`…/inbox/customers/:customerId` for edit and erase. This slice mounts reads under
`/api/workspaces/:workspaceId/customers` so the Customers module does not depend on the inbox router.

## Product assumptions to confirm

- `totalSpentMinor` is the value of the customer's non-cancelled orders, not payments received.
- Listing without a search is allowed to members with `inbox.read` (names and last four phone digits
  only); full phone, email, address and notes are never returned.
