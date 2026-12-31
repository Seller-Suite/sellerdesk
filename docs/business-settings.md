# Business settings (P0-20)

Scope: the seller's business profile for one workspace, read and updated by someone who holds the
existing `workspace.settings` permission (owner and admin). Roles, invitations, membership and auth
belong to P0-21 and are untouched. Product direction is in the [roadmap](product-roadmap.md); the
fields are those of D-61 in [unified-inbox/09](unified-inbox/09-pr-roadmap.md).

## 1. API

`GET` and `PATCH` `/api/workspaces/:workspaceId/business-settings`. Both need a signed-in session,
an active membership (anything else is 404) and `workspace.settings` (otherwise 403). The workspace
id comes from the checked path, never the body. Responses are `private, no-store` (set by
`requireAuth`), because they carry the tax ID and company email.

| Field                                                | Read | Update                                  |
| ---------------------------------------------------- | ---- | --------------------------------------- |
| `name`, `timezone`, `category`                       | yes  | yes, required, cannot be cleared        |
| `description`, `websiteUrl`, `taxId`, `companyEmail` | yes  | yes, optional; blank or `null` clears   |
| `country`, `currency`                                | yes  | **no**: rejected with 422 (strict body) |
| `version`                                            | yes  | sent back as `expectedVersion`          |
| `lockedFields`, `readiness`                          | yes  | read-only, derived                      |

The body is a strict object: an unknown key (including `country`, `currency`, `taxRateBps`,
`workspaceId`, `status`) is a 422, and a request that changes nothing is a 422.

### Compare and set

`version` is the row's `updated_at` cut to milliseconds, as an ISO string (no migration was needed).
The update takes a row lock (`SELECT ... FOR UPDATE`), compares the version, and either answers 409
`settings_version_conflict` (nothing written, nothing audited) or writes. Each real write moves
`updated_at` at least one millisecond forward (`greatest(clock_timestamp(), old + 1 ms)`), so two
writes can never share a token. A request whose values equal the stored ones answers 200 with the
unchanged settings, writes nothing and adds no audit row. Concurrent writers with one token: exactly
one wins (tested on real Postgres).

### Fresh authorization

The middleware result is only a claim. Both the read and the write re-check, in the same transaction
as the data access, that the member row belongs to this user and this workspace, is not removed, and
that the workspace is active; then that the member's **current** role grants `workspace.settings`
(the claimed permissions can only narrow this). For a write the member row is share-locked before the
workspace row is locked for update, so a removal or demotion that committed first is seen and one in
flight makes the write wait and then fail. The read selects the workspace only while it is active and share-locks it (member first, then workspace, the same order as the write; the write uses `FOR NO KEY UPDATE`), so a deletion in flight waits for a read or is seen by it, and a deleting workspace never returns its tax ID or email. A caller who is no longer a member answers 404; a member
who lost the permission answers 403; neither writes, audits or returns settings. Session revocation
inside the transaction is not possible: `SessionUser` carries no session id, and the session is read
uncached just before the route runs.

### Audit

A real change writes one `workspace.settings_updated` row in the same transaction, so an audit
failure rolls the change back. Metadata is `{ changedFields, fromVersion, toVersion }` only (Zod
allowlist, `businessSettingsAuditMetadataSchema`): never a value, so the tax ID and company email
never reach the audit table. The actor is the session user and the member id.

### Privacy and readiness

Reading needs `workspace.settings` too, so agents and moderators never receive the tax ID or company
email. `readiness` is three plain facts (`orderCurrencySupported`, `taxIdProvided`,
`companyEmailProvided`), not a verdict on tax or invoice validity. `orderCurrencySupported` is
`currency` in `ORDER_CURRENCIES` (INR at launch).

No rollout gate was added, changed or enabled. The existing gates (`ORDERS_CREATE_ENABLED`,
`CATALOG_WRITES_ENABLED`) are untouched.

## 2. Client

- `@repo/api-client`: `getBusinessSettings`, `updateBusinessSettings` (validates the body before the
  network, `cache: 'no-store'`).
- `apps/expo/src/settings/`: `BusinessSettingsScreen` (route `(workspace)/business-settings`).
  States: waiting for session or workspace, permission denial (no request is sent), load failure with
  retry, server denial (no retry), and the form.
- The form keeps the settings its draft is based on, so a background refresh cannot change the version
  it sends. Save sends only changed fields. Validation uses the shared contract schema. A failed save
  keeps the draft; a stale version shows a banner and replaces the draft only when the seller asks.
  Discard asks first. The browser warns before closing with unsaved edits (web only; native has no
  such event and the route is not blocked on back navigation).
- Scope: the screen follows the #82 private-read pattern. A visit is bound to user, session id, API
  client, workspace and permission set; any change remounts it. A refetching or failed session hides
  the form and drops its cache entry (the draft is discarded on purpose). A 401, 403 or 404 on read or
  save closes the settings for the visit. The cache entry is per mount and removed on teardown. A save
  answer is never written to the query cache and is ignored once the view is retired. Fields are
  locked and a second save is not dispatched while a save is pending (a synchronous lock, not the rendered pending flag). The session must be settled (not pending, not refetching, no error) and its `session.userId` must equal `user.id`, otherwise nothing is read or shown. The read, its retry and the reload check a live view, visit and authenticated scope before the request leaves and before the answer is kept; each form instance has its own liveness, so a retained callback from a replaced form does nothing. The save lock and the pause live in a per-visit save gate, not in the form, so replacing the form inside the same visit (for example when the session settles again) cannot unlock writes: a save still in flight when its form closes counts as unknown, and only a successful reload of the latest settings, with no save in flight, lifts the pause. The recovery button sits beside the error banner, not inside it, because the banner is one accessible element. A save that may have been applied (no answer, or a 5xx) pauses saving and asks the seller to load the latest settings instead of offering a retry; Load latest stays disabled while a save is in flight. The pause is a synchronous latch set before the one-flight lock opens, and a save is dispatched only by the latest render's callback (same draft generation and base version), so a callback retained from before the failure or from an older draft does nothing; only a successful reload, which mounts a fresh form, clears the pause. The save mutation also never waits for the network (`networkMode: 'always'`), so nothing is queued offline and replayed later under another session, and inside the mutation, right before the request leaves, it checks the exact form, draft generation, base version, live scope, visit and API client; a stale save sends nothing and is not reported as an unknown outcome. `api-client` rejects a response
  whose `workspaceId` is not the requested one.
- Browsers may call `PATCH` cross-origin: `PATCH` is in the CORS methods; origins, credentials and allowed headers are unchanged. The timezone is trimmed before it is checked.
- Country and currency are shown read-only with a plain explanation.

## 3. Blocked: product and tax policy that does not exist yet

These are deliberately **not** implemented. Each needs a product decision before code.

1. **Changing currency or country.** No rule says what happens to existing orders, order snapshots,
   catalog prices (stored in minor units of the workspace currency) or payment history when the
   currency changes, and `ORDER_CURRENCIES` is INR only. Both fields are read-only after onboarding.
   Needed: when a change is allowed (for example only before the first order or catalog price), and
   the effect on prices.
2. **GST configuration.** D-61 removed the GSTIN profile and Q-54 (tax ID validation) is open. The
   only approved field is `taxId`, free text of 1 to 50 characters with no country rule. No GST
   registration status, GSTIN format check, state or place of supply, default tax rate, composition
   scheme or invoice tax display was added. The screen says so and does not claim tax compliance.
   Needed: Q-54, plus what an invoice must show.
3. **Which profile fields an invoice requires.** `readiness` reports facts only until that exists.
4. **Timezone effect on stored data.** The timezone is editable (the `PATCH` row in
   `unified-inbox/01-architecture.md` lists name and timezone), but no rule says how it affects existing scheduled or displayed dates.
5. **Closed-workspace edits.** Updates apply only to active workspaces (the membership lookup requires
   it); there is no rule for suspended or deleting workspaces.

## 4. Staged shared integration

The settings-owned files are self-contained. These shared files take a small, isolated hunk each and
are kept in a separate commit so the central integrator can re-apply or drop them under the lock:

| File                                                  | Hunk                                                     |
| ----------------------------------------------------- | -------------------------------------------------------- |
| `packages/contracts/src/index.ts`                     | barrel exports of `businessSettings.ts`                  |
| `packages/contracts/src/apiErrors.ts` (+ its test)    | `SETTINGS_VERSION_CONFLICT: 'settings_version_conflict'` |
| `packages/api-client/src/index.ts`                    | export of the two functions                              |
| `apps/api/src/app.ts`, `types.ts`, `index.ts`         | optional `businessSettingsRoutes` mount and wiring       |
| `apps/expo/src/app/(workspace)/business-settings.tsx` | thin route re-export of the screen                       |

No migration, shell, navigation, sidebar, role, invitation or auth file is changed. Nothing links to
the new route yet; adding the Settings entry is a shell change left to its owner.
