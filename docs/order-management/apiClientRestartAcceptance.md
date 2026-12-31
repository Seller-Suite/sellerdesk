# Restart acceptance over the production composition

Owner test: [`apps/api/__tests__/db/apiClientRestartAcceptance.test.ts`](../../apps/api/__tests__/db/apiClientRestartAcceptance.test.ts).
Harness: [`apps/api/__tests__/utils/restartHarness.ts`](../../apps/api/__tests__/utils/restartHarness.ts).
Written against main `c9501525debf98859a96eae1bb2f54c256731f1b` (which includes #139 to #144), test and doc only: no
runtime, shared fixture, lockfile, config or dependency change, and neither #129's nor #113's files are edited.

Not a duplicate of [`apiClientReleaseRegression.md`](apiClientReleaseRegression.md) (one process, gates as literals) or
[`apiClientAcceptance.md`](apiClientAcceptance.md) (wrapper lifecycle and rollback in one process). Here a "process" is
`bootApi(db, env)`: the API composed the way `apps/api/src/index.ts` composes it, and a **restart** is booting it again from a
freshly parsed environment over the same database. What the harness takes from production, not from literals:

- the real `parseEnv` and the real gate helpers (`isOrderCreateEnabled`, `isManualOrderCreateEnabled`,
  `isCatalogWritesEnabled`, `isStockAdjustEnabled`), so gates default closed and open only when the environment names them;
- the real `createSessionUserReader` over an account lookup that reads the real `users` table (role and verified-email
  state are live rows, not test constants); only the cookie-to-account step of Better Auth is replaced;
- the mounted admin users route over the real `createAdminUsersDependencies`, the AI route with `agent: null` as in `index.ts`
  (wrapping the real conversation access to count reads), and the setup readiness route with `readinessConfigFromEnv`.

The admin users route is called by a raw in-process request, because no `@repo/api-client` wrapper exists for it. Typed wrappers used: `getWorkspaceWriteCapabilities`, `getReceiptHealth`, `requestAiProposal`, `createProduct`, `adjustStock`,
`createOrder`, `confirmOrder`, `recordOrderPayment`, `getOrderDetail`, `getPaymentHistory`.

## Cases

1. **Closed by default, opened only by the restarted environment.** Defaults: every capability false, product create 503, the AI
   route 503 for a real and for an unknown conversation with zero conversation reads and zero writes, readiness secrets
   `attention` and provider checks `not_checked` (never `ready`). After a restart naming the gates and synthetic secrets:
   capabilities true, readiness secrets `ok`, no secret value appears in the response, and the AI route is still 503.
2. **State and payment keys survive restarts.** An order and a payment are recorded in an open process. A closed restart serves
   the order, the payment history (admin and agent) and refuses payment writes (new key and same key) with 503 and no change;
   a reopened process answers the same key as a replay with no second ledger row. A member removed while the process was down is
   refused the private reads (404) on the next boot.
3. **Rollback, then restart.** A payment whose ledger insert is failed by a test-only trigger answers 500, changes nothing and
   burns no key; the restarted process records the same key exactly once, and a second restart replays it.
4. **Mounted admin read and current session.** No session 401; an unverified account 401 (the admin route requires a verified
   email, the workspace routes do not); a verified non-administrator 403; an administrator lists users with the exact allowlisted
   fields and `private, no-store`; a bad page is 400. A global administrator is not a workspace member (404, nothing returned). A
   demotion made while the process was down is enforced by the restarted process.
5. **Brand compatibility (API environment names only).** The legacy `SELLERDESK_WEB_URL` and canonical `SELLERSET_WEB_URL` names boot to identical parsed
   values and identical capability, order and payment-history answers; a conflicting pair stops the boot with an error that names
   only the variables, composes nothing and leaves a running process and the database untouched.
6. **Tenant refusal on both boots.** Another workspace gets 404 for the AI route, capabilities, readiness and payment history
   on a closed and on an open boot, so it never learns that the AI route is unconfigured or a gate is closed.

## Checked

Deliberate mutations in a scratch copy, each restored: admin role check removed, conflicting web URLs accepted, readiness
reporting the app secret as set (run A: cases 1, 4 and 5 failed); admin route no longer requiring a verified email and AI
route reading the conversation before answering unavailable (run B: cases 1 and 4 failed); the payment write gate ignored
(run C: case 2 failed). Cases 3 and 6 were not mutation-checked.

## Limits

- Replaced: only Better Auth's cookie lookup. Not covered: real Better Auth cookie names, the server-side `AUTH_APP_NAME`
  display default that #144 changed to `SellerSet` (it only appears through the real auth router, which this harness does not
  build), the real auth router, Bun's server, Redis, and process signals. #144's client cookie and theme storage compatibility is
  tested in `apps/expo/__tests__` and not here. A "restart" here is a fresh composition in the same test process, not a new OS
  process.
- `bootApi` repeats the route wiring of `index.ts` (as `apiClientAcceptance` and `releaseHarness` do for theirs): keep it in
  step when routes are added. It does not mount the inbox, webhook, template, assignment or member routes.
- The AI provider transport added by #143 is not exercised: the mounted route has no provider, so only the unavailable
  behaviour is accepted here. #141's session binding of payment history and #140's actor snapshot race are covered by their own
  suites; here they appear only as authorised reads and refusals across restarts.
- Not covered, pending actual merge: the future canonical Inbox host and any invoice or provider path.
- Same documented relative import of the client wrapper modules as the earlier suites.

## Run it

```bash
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
pnpm --filter @repo/api test:db -- __tests__/db/apiClientRestartAcceptance.test.ts
```
