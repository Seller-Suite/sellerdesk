# Order detail and lifecycle: delivery note

Branch `wibey/sellerdesk-o1-h-fulfillment-progression`. The order detail screen, the order steps, payment and refund entry, the return lifecycle with inspected restock, and the Expo route that hosts them. The screen lives in the workspace package `@repo/orders`; the route is a thin adapter in `apps/expo`.

Status: implemented and verified by unit tests, typecheck, lint, the real-Postgres API sweep and a web export. Browser runs and a visual comparison with the Figma frames were not performed.

## What the screen shows

- Header with the order number and four state badges (order, payment, fulfilment, return), each named for screen readers.
- The steps the current state allows, grouped Order, Fulfilment and Return: confirm, process, cancel, pack, unpack, ship, deliver, return to origin, request return, approve, reject, receive and close. Cancel asks for confirmation first. A step the role may not take is shown disabled with one role note.
- Payment summary per order (paid, refunded, net paid, remaining) and two forms: record a payment and record a refund. Amounts are typed in rupees and parsed without floats; each form checks the limit before sending.
- Return card with a restock form: one quantity per inspected line, checked against the ordered quantity before sending. The request body is `{ lines: [{ orderItemId, quantity }] }`.
- Items, totals, customer and shipping address, and a state summary labelled as current state only.
- Wide layouts place the sections in two columns; narrow layouts stack them with the steps and totals first.

## Rules the screen follows

- The server decides. `actionRules.ts` runs the contract guards (`assertOrderStatusTransition`, `assertFulfilmentStatusTransition`, `assertReturnStatusTransition`) plus the entry-fulfilment checks the API also applies. The client never invents a state, and it hides steps only to avoid offering what the server would refuse.
- Client permission checks shape the screen only. Step permissions mirror the API (`orders.create` for every step and restock; `orders.recordPayment` and `orders.recordRefund` for ledger entries).
- Pack and unpack send the version on screen. After every settled step, entry or restock, the order is refetched, success or refusal.
- Nothing is shown as done until the server confirms it. There is no optimistic success for steps, payments, refunds or restock.
- No mutation retries automatically: the hooks set `retry: false` explicitly, so an app-level default cannot resend a change.
- Ledger entries carry an `Idempotency-Key` chosen per submission. A seller's retry after a dropped connection sends the same key for the same payload, so the server replays the first entry instead of recording a second one.
- Steps and restock do not offer a retry after a dropped connection, because the change may already be saved and a repeat would be refused. The screen says so, and the refetch shows the server's state.
- Failed reads and writes map to explicit states: 401 session ended; 403 cannot view or act; 404 not found, with a way back; 409 version conflict, with reload; 409 other, with the restock conflict copy where it applies; 422 field messages beside the fields; 503 write gate off, shown as information with no reload; network and unknown failures, with retry only where it is safe.
- Query key `['orders', 'detail', workspaceId, orderId]`. `orders` joins the workspace-scoped query roots so cached detail for another business is removed on a workspace switch.

## Commits

Earlier in this branch (contracts, api-client and API typing, already in history):

- `2657788` feat(contracts): response schemas for order detail, steps, restock and ledger entries
- `10acc75` fix(api): register payment and refund routes by literal path
- `c4125a5` feat(api-client): typed order detail, lifecycle, restock, payment and refund requests

This pass:

- `8a02c17` feat(orders): scaffold order detail package with action rules, requests and hooks
- `fc4b52d` feat(orders): order detail screen with actions, payment, return and restock forms
- `c69c9aa` fix(orders): never retry a mutation automatically and show the step role note once
- `840e8d4` test(orders): cover order detail rules, requests, hooks, forms and screen
- `4e562c6` chore(expo): depend on @repo/orders and record the workspace link in the lockfile
- `501dddb` feat(expo): order detail route at /orders/:orderId
- this note (last commit)

## Files

- `packages/orders/`: `package.json`, `tsconfig.json`, `jest.config.cjs`; `src/` (constants, types, utils, actionRules, `api/orderRequests.ts`, a query-key module and four hooks, the components, `screens/orderDetailScreen.tsx`, `index.ts`, `nativewind.d.ts`); `__tests__/` (12 suites, with synthetic fixtures and a fake API client under `__tests__/utils/`).
- `apps/expo/src/app/(workspace)/orders/[orderId].tsx`: route adapter.
- `apps/expo/src/providers/constants.ts`: `orders` added to `WORKSPACE_SCOPED_QUERY_ROOTS`.
- `apps/expo/package.json`: `@repo/orders` dependency.
- `apps/expo/__tests__/app/(workspace)/orderDetail.test.tsx`, `apps/expo/__tests__/providers/utils.test.ts`: route and scoped-key tests.
- `pnpm-lock.yaml`: the `packages/orders` importer and the `apps/expo` link.

The order list and the create-order modal were not changed.

## Verification

Run from the worktree; results are from this pass unless marked otherwise.

- `packages/orders` Jest (`--runInBand --coverage`): 12 suites, 108 tests, all pass; exit 0. Coverage: statements 99.68%, branches 94.49%, functions 100%, lines 99.67% (threshold 90%).
- `packages/orders` `tsc --noEmit` (includes `__tests__`): clean.
- `packages/orders` ESLint (`src __tests__`, `--max-warnings=0`): clean. Prettier `--check`: clean.
- `apps/expo` Jest (full, `--runInBand`): 54 suites, 556 tests, all pass. The process reported "did not exit" after the run, so it was stopped by hand; this was not investigated (see gaps).
- `apps/expo` `tsc --noEmit`: clean. ESLint on the changed Expo files and Prettier: clean. The full-app lint was not run.
- `apps/api` Jest (unit, `--runInBand`): 59 suites, 1,279 tests, all pass; exit 0.
- `apps/api` lint and Prettier on `src/modules/orderPayments`: clean.
- `apps/api` `tsc --noEmit` (final state): clean.
- `packages/contracts` Jest (final state): 18 suites, 381 tests, all pass.
- `packages/api-client` Jest (final state): 6 suites, 102 tests, all pass.
- `apps/api` real-Postgres sweep (`jest.db.config.cjs --runInBand`, disposable container on `127.0.0.1:55465`): 29 suites, 737 tests, all pass; exit 0. No connection-timeout failures in this run.
- Web bundle: `EXPO_PUBLIC_API_URL=http://localhost:3001 expo export --platform web` into a temporary directory outside the repo: exit 0. Without `EXPO_PUBLIC_API_URL` the export fails by design (non-development builds require it). Only the export was run; the exported files were not served or opened in a browser.
- Native bundles and device runs: not performed.
- Browser at 393 px and 1280 px: not performed. The route sits behind sign-in and needs a seeded workspace and order against a running API; neither was set up in this pass.

## Design reference

- Figma reconnaissance (read-only; notes kept outside the repo; premium file, order detail frames 615:78242 desktop, 615:80428 mobile, 615:83222 tablet and 615:86016 dark). The tokens in the notes match `packages/theme` light and dark exactly.
- Desktop layout in Figma: a snapshot card beside a current-task card. Mobile: current task first, then the snapshot, with a pinned action bar. The screen follows the section order; the pinned action bar is not built.
- Not built, because the repo has no backing for them: tracking and carrier fields; the order timeline; advances and allocation; the COD expected status and COD set-up; external evidence and its retry; the damaged-return path; the cancel reason; return reason and quantity; store pickup; the pickup and RTO statuses shown in the design.
- Refund stance conflicts between the Working frames ("Not recorded") and the older frames (manual refund). The API supports a manual refund ledger write, so the screen offers it. A decision is needed.

## Gaps and decisions needed

1. No ledger entry list endpoint. The screen shows the payment summary only; individual payment and refund entries are not listed.
2. No restock history. A line already restocked is refused with a 409, and the form says so.
3. No order history or audit read. The state summary is labelled as current state only.
4. The order status `returned` is not reachable through the API, so the screen never shows it as a result of a step.
5. No customer name in the order read. The recipient comes from the address snapshot.
6. No tracking or carrier. Ship and deliver take no tracking data.
7. The return-request precondition (delivered or returned-to-origin) lives in the contract helper that the API also calls, and the client rule uses that same helper.
8. The order list (owned by another change) should key its queries with the workspace id at index 2, for example `['orders', 'list', workspaceId, filters]`. Keys shaped `['orders', workspaceId, filters]` are not cleared on a workspace switch by the scoped-root rule.
9. `babel-preset-expo` is only a transitive dependency of `expo`. Under the isolated pnpm linker, `apps/expo` cannot resolve it from its own `babel.config.js` in a fresh worktree. Declare it or confirm how CI resolves it.
10. The `apps/expo` full Jest run did not exit after completion. The route test and the package suites exit cleanly. Whether the open handle predates this branch was not checked.
11. The lockfile edits were checked by YAML parse and by comparing the importer with `packages/orders/package.json`. `pnpm install --frozen-lockfile` was not run.

## Environment notes

- Worktree-only links, not committed: `node_modules` entries for `packages/orders`, `packages/auth` (declared dependencies, linked from the store and the workspace), and `apps/expo` (`@repo/orders`, `babel-preset-expo`); `@babel/runtime` links where a package resolves it from its own folder.
- Node is v22; the repo engines ask for 24. Tooling ran.
- The real-Postgres sweep used a container created for this pass and removed at the end.

## Recovered continuation on main

The previous sections record the original Wibey worktree, not the current checkout or release
status. The twelve saved commits and the subsequent authorization hardening were replayed onto
main `54f150b07a509c4ededdf4e5aa3d0d9ba6037493`, including the already merged #63 read-only
Orders list. Both original API client list/detail exports remain compatible. The existing list
now opens the lifecycle detail, rather than a separate read-only detail; it retains its exact
filters and pagination. Its read cache is scoped to the user, workspace and permission set.
The lifecycle query and mutations refuse stale scope; mutations are not queued offline or retried
automatically and late answers do not refresh an unmounted screen.

The frozen pnpm 10.11.1 install on Node 24 succeeded. The scoped unit/API/contract suites and
actual HTTP flows on disposable local PostgreSQL were verified in this continuation. No
database migration, release-gate change, provider call or production write is part of this slice.
The original design references above are retained for traceability only; the recovered changes
have not been checked against updated Figma or a real browser/device. Order search and
address-conditional offline fulfilment are separate changes and are not included here.
