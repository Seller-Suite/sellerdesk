# Release regression: settings, actors, gates and rollback across the merged surfaces

Owner test: [`apps/api/__tests__/db/apiClientReleaseRegression.test.ts`](../../apps/api/__tests__/db/apiClientReleaseRegression.test.ts).
Harness: [`apps/api/__tests__/utils/releaseHarness.ts`](../../apps/api/__tests__/utils/releaseHarness.ts) (new, separate from
`apiClientHarness.ts`, which is unchanged). Written against local main `76429a4219d15f0d97166cca369586424a1a465d` (original release candidate `635fb0f1`), and re-verified on that commit combined with the ManualReturns fixture `8ea113f8` (which adds the independent manual order create gate), with no production
source, fixture, config, schema, lockfile or dependency change.

It extends [`apiClientAcceptance.md`](apiClientAcceptance.md) with cases that are interactions between the now merged
assignment, member, customer, order, catalog, stock and business-settings surfaces. The typed wrappers
(`getBusinessSettings`, `updateBusinessSettings`, `getMemberManagement`, `changeWorkspaceMemberRole`, `removeWorkspaceMember`,
`getCustomerErasureImpact`, `getConversationAssignment`, `changeConversationAssignment`, `listAssignableMembers`, and the
existing order, catalog and stock wrappers) run through the real composed Hono app in process over a real Postgres. Synthetic
data only; no provider, payment or message send.

## Cases

- **Actor refusal, zero writes.** No session: every new surface answers 401. Another workspace's admin: 404 `workspace_not_found`,
  with no workspace, member, customer or conversation id in the error. The same admin from inside a workspace of its own using the
  seller's customer, conversation and member ids: 404 (conversation or customer not found), and assigning the seller's
  conversation to the other workspace's member: 422 `assignee_unavailable`. An agent: 403 on settings read and update, on the
  erasure-impact preview and on product create, while the same agent can still assign a conversation (a permission-specific
  refusal, not a blanket one). A removed member: 404 on every surface and on order create, an existing assignment to them is
  untouched, and assigning another conversation to them is 422. Each refusal case compares a full snapshot (the shared tables plus
  workspaces, members, conversations and audit events) before and after.
- **Independent gates.** For all gates closed, the shared order-write gate only, the manual create gate only, both order
  gates together, product create only and stock adjust only: the advertised capabilities match the gates (`canCreateOrder`
  needs the manual create gate **and** the shared order-write gate); the customer picker follows the same two gates (503
  otherwise); the member roster always reports `writesEnabled: false` with no affordances; role change and removal answer 503
  `service_unavailable`; each closed order, product-create and stock write answers 503; all with a zero-write snapshot. Business
  settings have no write gate of their own, so a settings save and an assignment still succeed with every commerce gate closed, and
  the only tables that move are workspaces, audit events and conversations; the capabilities do not change.
- **Manual order create gate.** `GATES_OPEN` leaves manual creation closed (the secure default, as in production);
  `GATES_OPEN_MANUAL` opens it and is used only by cases that positively create orders. With both gates on: capability, picker
  and create work, a created order reserves nothing, and a replay of the same key writes nothing more. With the shared gate alone,
  create is refused with the key unspent while an existing order can still be confirmed; with the manual gate alone both create
  and confirm answer 503.
- **Atomic rollback.** A settings save whose audit row cannot be written (test-only trigger on the disposable database) answers
  500, leaves the whole snapshot, the settings read and the order detail identical, then the same version saves once on retry. An
  assignment whose handler-change UPDATE is failed by a test-only trigger (firing after the row is updated, so the revision bump is
  rolled back with it) leaves the handler and revision as they were; the retry then applies once and a repeat is a no-write replay. Two racing saves from one version: exactly one wins, the loser is a 409
  `settings_version_conflict`, one audit row is added, commerce tables are untouched, and a later stale save changes nothing.

## Not repeated here

`businessSettings.test.ts` already covers the settings audit rollback and the multi-writer race at service level, and
`inboxAssignment.test.ts` covers assignment over HTTP. What is new here is that those paths run through the typed wrappers, and
that every refusal and rollback is proven against a full cross-surface snapshot (orders, stock, catalog, members, conversations,
audit) rather than the one module's own tables.

## Checked, with a note on one result

Deliberate mutations, each reverted with `git checkout` of the single production file: the assignee-eligibility check removed
(two cases failed: foreign member and removed member); the settings permission removed at both the route and the service layer
(the agent case failed). Removing only the route layer is not caught, by design: the service re-checks the permission against the
database on its own, so either layer alone still refuses.

## Limits

1. The conversation assignment routes are merged and tested but **not mounted** in `apps/api/src/index.ts`; the harness mounts
   them beside the application, as that module's comment directs. This proves the module, not the production wiring.
2. Member role change and removal are gated off in the production wiring (`writesEnabled: false`), so this suite asserts the 503
   and zero writes, not a successful member change. Successful member administration is covered at database level in `workspaceMembers.test.ts` and `workspaceMemberRoutes.test.ts`.
3. The settings-save failure is forced by a test-only trigger, so it shows rollback of the real write path, not a particular
   production failure.
4. The same relative private import of the client source as in `apiClientAcceptance.md` (staged limit 1) applies and is
   unchanged.
5. Not covered: financial or provider paths, the React hooks and screens, browser cookie mode.

## Run it

```bash
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
pnpm --filter @repo/api test:db -- __tests__/db/apiClientReleaseRegression.test.ts
```

The harness refuses a non-loopback URL and creates and drops its own database per run.
