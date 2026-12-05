# 09 — Unified Inbox PR roadmap

> Status: PLAN. Docs only. No branch, commit or pull request has been opened from this file yet. Last updated 2026-12-04.
> Owner of **order and status**: this file. Owner of **task detail**: `05-implementation-tasks.md`. Where the two disagree on detail, 05 wins; where they disagree on order, the order here wins and the disagreement is listed in §7.

## 1. How to read this doc

This file lists the pull requests (PRs) for the Unified Inbox in the order to open them. Each block says what the PR does, why it sits in that position, what must be true before starting, how to check it, and what is still undecided. A reader with no memory of the planning sessions should be able to pick the next open block and start.

Read in this order: this file for the order and status, then the task in `05-implementation-tasks.md` for the full steps, then the spec sections that task cites.

### 1.1 Documents in `docs/unified-inbox/`

| File                           | Covers                                                                                                                                                                                                                                                              | Read it for                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `01-architecture.md`           | Decisions DEC-1…13 (§1), scope (§2), components (§3), flows F1–F7 (§4), API routes, error codes, DTOs, enums, env names, metrics (§5), cross-cutting rules (§6)                                                                                                     | Binding names: routes, enums, error codes, env variables |
| `02-database-and-semantics.md` | Tables (§1), write transaction (§2.1), unread, Needs Action, window, delivery, search and keyset rules (§2), verification gates and spikes SP-01…SP-09 (§6), questions Q-DB-1…20 (§7)                                                                               | Schema and the rules the projection tests check          |
| `03-meta-integration.md`       | Meta program PP-1…PP-8 (§A), env and routes (§A3–A4), WhatsApp rules (§B), Instagram rules (§C), shared Graph, webhook and error rules (§D), security (§F), unknowns G1…G32 (§G), decisions 1…48 (§H), questions Q-META-1…12 (§I)                                   | Anything that talks to Meta                              |
| `04-frontend.md`               | Routes and packages (§1), components (§2), tokens (§3), responsive modes (§4), data layer (§5), states (§6), composer (§7), dependencies (§8), tests TA-01…16 and Maestro flows M-01…08 (§9), risks R1…R8 (§10), decisions DEC-A…G (§11), questions Q-FE-1…15 (§12) | Screens, UI states and UI tests                          |
| `05-implementation-tasks.md`   | Every task with goal, steps, tests and size; milestones (table); execution order within M1; critical path; dependency appendix; post-pilot backlog                                                                                                                  | The full spec of one task                                |
| `06-open-questions.md`         | Answered decisions (§A), open questions that need a human (§A2), product decisions (§B), engineering decisions (§C), facts only Meta can answer (§D)                                                                                                                | Anything that says "decision" or "open"                  |
| `07-plans-and-entitlements.md` | Plan model, rules EN-1…EN-13 (§1), entitlement keys (§3), schema (§4), plan config (§4a), enforcement gates (§5), admin API (§6), tests (§8), assumptions A1…A21 (§11)                                                                                              | Plan limits and feature flags                            |
| `08-roles-and-permissions.md`  | Roles `owner`, `admin`, `moderator`, `agent` (§1), permission matrix (§1.1), who may change whose role (§1.2), enforcement (§1.3), tests (§2)                                                                                                                       | Anything that checks who may do what                     |
| `09-pr-roadmap.md`             | This file: PR order, status, receive-only slice, parallel work, pending decisions and risks                                                                                                                                                                         | Order, status and what is blocked                        |

`AGENTS.md` at the repository root is the general engineering guide. Section 8 explains how it relates to these documents.

### 1.2 IDs used in this folder

| Pattern                                   | Meaning                                                                                                                                                                                                                                 |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PR-NN`                                   | A position in this file. PR numbers are the order to open the PRs. They change only when this file is renumbered. Task IDs never change.                                                                                                |
| `T-001`…`T-004`                           | Phase 0 tasks: ground rules, licence notice, baseline, and the Meta program started by the user.                                                                                                                                        |
| `SP-01`…`SP-09`                           | Spikes. Each one closes unknowns and records its result in the spec. `SP-06` is defined in `02` §6. `SP-07` is defined in `02` §6, `04` §11 and `01` DEC-8. `SP-08` is defined in `04` §10–11. None of these three has a heading in 05. |
| `ENT-01`…`ENT-07`                         | Plan and entitlement tasks. The rules they implement are `EN-1`…`EN-13` in `07` §1. Do not confuse the two.                                                                                                                             |
| `FND-01`…`FND-19`                         | Foundation tasks: shared contracts, workspaces, auth middleware, api-client, UI primitives, shell.                                                                                                                                      |
| `DB-01`…`DB-07`                           | Schema tasks (spec `02` §1). Not the same as decisions `DB-1`…`DB-13` in `02` §0, which share the prefix.                                                                                                                               |
| `PRJ-01`…`PRJ-08`                         | Projection domain: pure rules and write transactions that keep conversations correct (spec `02` §2).                                                                                                                                    |
| `API-01`…`API-08`                         | HTTP routes (spec `01` §5).                                                                                                                                                                                                             |
| `META-01`…`META-14`                       | Meta integration: Graph client, webhooks, WhatsApp and Instagram flows, loops (spec `03`).                                                                                                                                              |
| `UI-01`…`UI-11`                           | Frontend tasks (spec `04`).                                                                                                                                                                                                             |
| `REL-01`…`REL-07`                         | Hardening and release tasks.                                                                                                                                                                                                            |
| `IMP-01`…`IMP-03`, `MSG-01`…`MSG-02`      | Post-pilot tasks: history import, WhatsApp Coexistence, Messenger.                                                                                                                                                                      |
| `DEC-1`…`DEC-13`                          | Decisions in `01` §1. `DEC-A`…`DEC-G` are frontend decisions in `04` §11.                                                                                                                                                               |
| `Q-n`                                     | Human questions in `06`. Each has a default that applies until someone answers.                                                                                                                                                         |
| `Q-DB-n`, `Q-META-n`, `Q-FE-n`            | Area questions at the end of `02` §7, `03` §I and `04` §12.                                                                                                                                                                             |
| `W1`…`W19`, `IG1`…`IG7`, `M1`…`M3`        | Meta rules in `03` §B, §C and §D1. `M1`…`M3` are Meta rules, not milestones.                                                                                                                                                            |
| `PP-1`…`PP-8`                             | Meta program prerequisites (`03` §A1). Non-engineering: app review, verification, legal pages.                                                                                                                                          |
| `A1`…`A21`                                | Assumptions in `07` §11 that a human must confirm.                                                                                                                                                                                      |
| `TA-01`…`TA-16`, `M-01`…`M-08`, `R1`…`R8` | Frontend test cases, Maestro flows and risks in `04`.                                                                                                                                                                                   |

### 1.3 Glossary

Only terms the docs use. One line each.

- **Business**: the seller-facing word for a workspace. Identifiers still say `workspace` (`01` §1).
- **Workspace**: one tenant. Every tenant row and query carries `workspace_id`.
- **Member**: an active row in `workspace_members`. The member's role decides permissions.
- **Permission**: a named capability such as `inbox.reply`. Routes check permissions, never role names (`08` §1.3).
- **Plan and entitlement**: SellerDesk's own subscription limits and feature flags, enforced on the server (`07`). This is not seller-to-customer billing.
- **Pilot gate**: the `INBOX_ENABLED_WORKSPACES` setting. A workspace outside it gets 404 for every inbox route (`01` §5.1).
- **Channel**: one connected WhatsApp number or Instagram account (`inbox_channels`).
- **Contact**: one person on one channel (`inbox_contacts`). A contact is not a customer by default.
- **Customer**: SellerDesk's own person record. It links to contacts only by an explicit action, never by name (`DEC-7`).
- **Conversation**: one per workspace, channel and contact (`DEC-4`).
- **seq**: a local monotonic number from `inbox_item_seq`. It orders messages and is the unread and Needs Action cursor (`DEC-5`).
- **Lock before nextval**: a writer locks the conversation row before it takes a `seq` value. This keeps `seq` safe as a cursor (`DEC-5`, `PRJ-08`).
- **Receipt**: a redacted, durable record of one webhook change. It is written before the fast HTTP 200 (`F1`, `META-02`).
- **Drain (`webhookDrain`)**: the loop that claims receipts with `SKIP LOCKED` and writes messages (`META-04`).
- **Outbox**: one row per provider send (`inbox_outbox`). The `outboxSender` loop calls Meta (`F2`, `META-06`).
- **Abandoned and "Delivery unconfirmed"**: a send whose outcome is unknown after the request may have left. It is never sent again automatically (`F2`, `R-AMBIG`).
- **Hold**: a status or receipt kept until its message arrives, instead of being dropped (`META-04`, `META-05`).
- **Window**: the 24-hour WhatsApp and Instagram reply window. It is anchored on the newest customer message by provider time, minus a safety margin (`03` H16).
- **Template (WhatsApp)**: a Meta-approved message. Only status `APPROVED` templates can be sent outside the window.
- **Unread**: a per-member state computed from the member's read cursor (`02` §2.4). It does not depend on status.
- **Needs Action**: a SellerDesk flag, derived as "customer spoke last" plus a manual flag (`02` §2.5). It is not a Chatwoot status.
- **Projection**: rows and columns derived from messages by the `PRJ` rules (`02` §2).
- **Status rank**: the ordering that stops a delivery status from moving backwards (`03` D3).
- **Echo**: a message the seller sent from the WhatsApp Business app or from Instagram. It is stored with origin `native_echo`. WhatsApp echoes are not subscribed in P0 (`03` H26).
- **Port (`InboxProvider`)**: the interface the inbox module uses. `metaNative` implements it and a fake implements it for tests (`01` §3, `API-01`).
- **Graph budget**: a per-workspace, per-channel cap on Meta calls. It fails closed (`DEC-11`, `03` M2).
- **Secret box**: the AES-256-GCM envelope that stores channel tokens (`03` §F, `FND-04`).
- **Fixture and rule 11**: recorded or synthetic payloads used in tests. No live Meta check runs until a public HTTPS URL exists (`05` §0 rule 11, `Q-2`).
- **Keyset cursor**: an opaque pagination token. Offsets are not used (`01` §5.1).
- **Tick**: the delivery mark on an outgoing message. Instagram shows a single tick (`Q-DB-10`).
- **Dead receipt**: a receipt that used up its bounded retries and was parked with a metric (`META-04`).
- **Erasure**: removal of a customer's content while the conversation shell stays (`REL-05`, `02` §1.5).

## 2. Ground rules for every PR

1. **Pre-step before PR-01.** The current branch `feat/auth-figma-flows` (HEAD `5defa45`) has not been merged. `git status` also shows many modified and deleted files and untracked docs, including `docs/unified-inbox/07-plans-and-entitlements.md`. Merge or commit the auth work, then clean the tree. Start every PR from an up-to-date `main` (HEAD `bb42f12` at the time of writing). Do not start a PR from the auth branch.
2. **One task, one branch, one reviewable change** (`05` §0 rule 1). If a task is bigger than one session, stop and split it. Record the split in 05 before writing code.
3. **Base branch: `main`.** `.github/workflows/ci.yml` runs on `main`.
4. **Branch name (PROPOSED).** Neither CONTRIBUTING nor AGENTS.md sets a branch rule. The repo uses `feat/…` and `codex/…` names, and commit subjects use Conventional Commits with a scope, for example `docs(inbox): …`. Proposed pattern: `<type>/inbox-<task-id-lowercase>-<slug>`, where `<type>` is `feat` for code, `fix` for a bug fix, and `docs` for docs, spikes and AGENTS.md changes. Each block below gives a proposed name.
5. **PR template.** `.github/pull_request_template.md` has a Summary, a Validation list, Visual changes and a Checklist. Tick only the validation items that apply. Add three inbox lines to the body: the task ID, the `PR-NN` from this file, and every live check that is "pending Q-2" (`05` rule 11).
6. **Changesets: none required today.** `.changeset/` does not exist, `@changesets/cli` is not installed, and the PR template has no changeset item. `docs/adding-changesets.md` is an optional guide. CONTRIBUTING asks for a `CHANGELOG.md` entry for starter changes and a root version bump when a released change should be discoverable. Whether product PRs follow that is undecided (§7, D-21).
7. **Standard checks.** Every command below exists in `package.json` unless the table says otherwise.

   | When                           | Run                                                                                                                                                                                                                             |
   | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Every code PR, focused         | `pnpm --filter @repo/<pkg> lint`, `pnpm --filter @repo/<pkg> typecheck`, `pnpm --filter @repo/<pkg> test`. Packages: `api`, `expo`, `api-client`, `auth`, `contracts`, `database`, `theme`, `ui`, `utils`.                      |
   | Formatting                     | `pnpm format:check` (whole repo). For a single Markdown file: `npx prettier --check <file>`.                                                                                                                                    |
   | Schema PR                      | `pnpm db:generate` (review the SQL; never hand-edit generated files). Then the real-Postgres tests. The command for them is not in `package.json` yet; `FND-03` must add it.                                                    |
   | Expo or UI PR                  | `pnpm test:app`, `pnpm export:web`. Run `pnpm expo:doctor` when dependencies or Expo config change. For native or UI changes, check a development build with `pnpm ios` or `pnpm android`.                                      |
   | Dependency or Expo config PR   | `pnpm install --frozen-lockfile`, `pnpm expo:doctor`, `pnpm audit:dependencies`. Native config or native dependency changes also trigger the `Native build` workflow.                                                           |
   | Scripts and architecture tests | `pnpm test:scripts` (includes `scripts/__tests__/architecture.test.mjs`), `pnpm lint:root`.                                                                                                                                     |
   | Only when relevant             | `pnpm check:workflows` for EAS workflow changes. `pnpm verify:template` for template initialisation, identity or toolchain changes.                                                                                             |
   | Before a milestone closes      | `pnpm check` (runs `format:check`, `build:packages`, `lint`, `typecheck`, `test`, `expo:config`). `05` §0 rule 4.                                                                                                               |
   | Not in `package.json` yet      | `pnpm --filter @repo/api plans:sync` (`ENT-07`, name proposed by 05), the real-Postgres test command (`FND-03`), and any `@repo/inbox` script (exists only after `UI-01` runs `pnpm generate`). Each PR that needs one adds it. |

8. **Completion report** (`AGENTS.md` §10 item 7). Every PR report lists: files changed; behaviour implemented; the exact commands run and their results; what was not run; remaining limitations; product decisions that need confirmation; live checks still pending Q-2. Do not say a check passed unless it ran.
9. **Secrets and env.** Never commit `.env` files. `.env.example` holds names and placeholders only (`AGENTS.md` §4). New env names go into the zod schema, `turbo.json` `globalEnv` and `.env.example` in the same PR (`05` §0 rule 7). Values never go into code, docs, fixtures or commits.
10. **Migrations.** Generate with `pnpm db:generate` and review the SQL. Use custom SQL only through `drizzle-kit generate --custom`, and only for extensions and triggers that `02` names. No destructive migration without explicit approval. `pnpm db:migrate` runs against `apps/api/.env` when present, so use it only on a local database. Never run it on a shared or production database without approval (`AGENTS.md` §4).
11. **Stop and ask** when a task reaches an open question in `06`, `02` §7, `03` §I or `04` §12 that has no default, or when a default turns out wrong (`05` §0 rule 9). Do not guess a product rule.
12. **Live Meta gate** (`05` §0 rule 11). There is no public HTTPS URL yet (`Q-2`). Build webhook, parser, drain, send and connect code against fixtures and Graph mocks. Mark each live check "pending Q-2" in the PR. Do not set up tunnelling tools.
13. **Scope.** Do not add features that a task does not list, leave commented-out code, or add an alternative implementation (`05` §0 rule 10).

## 3. Milestone overview

Milestones come from `05` (table "Milestones"). The counts below include this file's extra items: the proposed seed script (PR-55) and the spike SP-08, which has no task in 05 (PR-28).

| M    | Name                      | Goal in one sentence                                                                               | PRs                                           | Exit demo ("what you can show")                                                                                                                                       |
| ---- | ------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0   | Ground and spikes         | Make the docs and tooling true, and record the spikes that need no public URL.                     | 7 (PR-01…07)                                  | `AGENTS.md` no longer names Chatwoot as the inbox engine; baseline failures listed; database role answer recorded; signature check test passes.                       |
| M1   | Foundations, plans, roles | Build an authenticated, workspace-scoped API with plan limits and a shared app shell.              | 27 (PR-08…34)                                 | A signed-in user creates a workspace, sees plan usage, and lands in the app shell with the built modules only.                                                        |
| M2   | Data and rules            | Create every inbox table and prove the projection rules with tests.                                | 15 (PR-35…49)                                 | Cross-tenant tests pass; the catalogue of projection cases passes on real Postgres; concurrent inbound writes create one contact and one conversation.                |
| M3   | Read-only inbox           | Show real conversation lists, threads and counts from webhook-ingested WhatsApp data.              | 17 (PR-50…66; PR-55 optional, PR-57 deferred) | A signed WhatsApp-shaped webhook payload appears in the list with an unread badge and opens as a thread. With Q-2 and a seeded channel, a real message does the same. |
| M4   | Send and connect          | Send and receive WhatsApp messages end to end, with templates, media and connect flows.            | 14 (PR-67…80; PR-73 deferred)                 | A seller replies, sees pending, sent and failed states, uses an approved template outside the window, and opens the customer panel.                                   |
| M5   | Instagram and hardening   | Add Instagram inbound, outbound and token refresh, and harden observability, security and erasure. | 11 (PR-81…91; PR-81 deferred)                 | Instagram text arrives and replies send after connect; the redaction scanner, security review and runbooks are done.                                                  |
| M6   | Pilot                     | Run pilot workspaces on the live Meta app behind the kill switch.                                  | 1 (PR-92)                                     | Two or more pilot workspaces receive and send live messages; `INBOX_ENABLED_WORKSPACES` disables the inbox in one step.                                               |
| Post | Post-pilot                | History import, WhatsApp Coexistence, Messenger, and realtime push. Not a release gate.            | 6 (PR-93…98)                                  | Imported history never changes live state; Messenger connects in a test Page; SSE hints update the list.                                                              |

Notes on the table:

- M0 contains SP-01, SP-03 and SP-04 in 05 (they close unknowns that need a public URL). They are placed where they become unblocked, in M3, M4 and M5 (PR-57, PR-73, PR-81). Their code does not wait for them (`05` rule 11).
- `05`'s M5 row lists `REL-*`, which includes REL-04. REL-04 is marked "Phase 2 (after pilot)" in 05 itself, so this file places it in Post (PR-98). See §7, D-23.
- UI-10 and UI-11 are missing from every milestone row in 05. This file places UI-10 in M3 and UI-11 in M5 (§7, D-23).
- The M1 row in 05 says "FND-* (incl. FND-19; FND-05 before ENT-01)". The PR list follows the execution order in 05 (its numbered steps), with one proposed move (ENT-07 before FND-07; §7, D-25). The critical path in 05's appendix is corrected in §6 (§7, D-24).

## 4. The PR list, in execution order

Each block gives the task, the branch (PROPOSED), what the PR changes, what it leaves out, what must be true first, how to check it, and when it is done. Full steps stay in `05`; each block links to its task's heading in `05`. SP-08 and PR-55 have no `05` heading, so they are not linked.

"Depends on" gives PR numbers first, then task IDs where that helps. "Pre-step" means the auth branch has been merged and the working tree is clean (§2 rule 1).

### M0 — Ground and spikes

#### PR-01 · T-001 · Align AGENTS.md with the native decision

- **Task:** [T-001](05-implementation-tasks.md#t-001--align-agentsmd-with-the-native-decision-s--approved-by-the-user-q-7) · size S · milestone M0 · receive-only slice: no
- **Branch:** `docs/inbox-t-001-agents-md-native` (PROPOSED) · **Depends on:** pre-step · **Touches:** `AGENTS.md` only
- **Does:**
  - Replaces the lines that name Chatwoot as the inbox engine (seven lines name it). Meta is called directly, and only through the `metaNative` adapter behind the `InboxProvider` port. Chatwoot stays a behavioural reference.
  - Fixes stale facts found in review: the Expo route path is `apps/expo/src/app/`; the styling line matches the decision in §7 (D-29); the package manager line matches `package.json` (pnpm 10.11.1, Node 24).
  - Keeps the rules that still apply: four inbox filters, divider-handle customer panel, server-side 24-hour window, private notes, no fake presence.
- **Not in this PR:** any other behaviour rule, or any other document.
- **Blocked by / needs:** the user reviews the diff before merge (answered as Q-7). If D-29 is still open, leave the styling line as it is and say so in the PR.
- **Tests:** none (docs). Run `pnpm format:check`.
- **Done when:** the user has merged it; a search for "Chatwoot" in `AGENTS.md` finds only lines that call it a reference.
- [ ] Merged

#### PR-02 · T-002 · Third-party notice scaffolding (conditional)

- **Task:** [T-002](05-implementation-tasks.md#t-002--third-party-notice-scaffolding-s--only-if-chatwoot-code-will-be-adapted) · size S · milestone M0 · receive-only slice: no
- **Branch:** `docs/inbox-t-002-third-party-notice` (PROPOSED, only if needed) · **Depends on:** none · **Touches:** `THIRD_PARTY_NOTICES.md`, header template
- **Does:**
  - Only if a Chatwoot file is translated (copied and adapted, not just read): adds `THIRD_PARTY_NOTICES.md` and a header with Chatwoot's copyright, the MIT permission text, the source path and the commit.
  - Never uses anything under Chatwoot's `enterprise/` directory.
- **Not in this PR:** anything under the default. Q-12 defaults to "reference only, no code adapted". If that holds, record it in 06 and close this block with no PR.
- **Blocked by / needs:** Q-12 (counsel is consulted only if code is adapted).
- **Tests:** none. Check the header against the source file.
- **Done when:** the file and header exist, or 06 records "reference only".
- [ ] Merged or closed as not needed

#### PR-03 · T-003 · Baseline verification

- **Task:** [T-003](05-implementation-tasks.md#t-003--baseline-verification-s) · size S · milestone M0 · receive-only slice: yes (prerequisite)
- **Branch:** `fix/inbox-t-003-baseline` (PROPOSED; `docs` if nothing needs fixing) · **Depends on:** pre-step · **Touches:** whatever a failure needs, nothing else
- **Does:**
  - Runs `pnpm install --frozen-lockfile` and `pnpm check` on the merged `main`, and records every failure.
  - Checks three known residues: `apps/expo/.maestro/smoke.yml` still asserts "Hello, world"; `apps/expo/app.config.ts` still has template values (`APP_SCHEME`, bundle ID); the `SECURITY.md` audit exception has a deadline that has passed.
- **Not in this PR:** feature work. Each failure is fixed in a small change or ticketed. Nothing else changes.
- **Blocked by / needs:** pre-step, with a clean working tree.
- **Tests:** existing suites only.
- **Done when:** the PR body lists the baseline result, and each failure is fixed or has a ticket.
- [ ] Merged

#### PR-04 · T-004 · Start the Meta program (external)

- **Task:** [T-004](05-implementation-tasks.md#t-004--start-the-meta-program-human-week-one-external--owner-the-user-q-33) · size external · milestone M0 · receive-only slice: no
- **Branch:** none (no code) · **Depends on:** none · **Touches:** the Meta program tracker, not the repository
- **Does:**
  - In week one the user starts the Meta program: PP-1 (app with WhatsApp and Instagram products, development mode), PP-2 (Business Verification), PP-3 (App Review), PP-4 (privacy, terms and data-deletion pages), PP-5 (Embedded Signup configuration), PP-6 (test users, WABA and numbers), PP-7 (production throughput), PP-8 (named owners). All are in `03` §A1.
  - Measures the lead times for PP-2 and PP-3 and records them in 06.
- **Not in this PR:** code, app IDs, secrets or live numbers in the repository (PP-8).
- **Blocked by / needs:** the user (Q-33). Today the user has developer permissions on the Meta app only (Q-8). Lead times are unknown (`03` A1). Development mode allows app roles and test recipients, so P0 can be built and tested before approval.
- **Tests:** none.
- **Done when:** owners are named; the app is in development mode with both products; lead-time estimates are in 06.
- [ ] Owners named and lead times recorded

#### PR-05 · SP-05 · Database role and CI Postgres

- **Task:** [SP-05](05-implementation-tasks.md#sp-05--database-role-and-ci-postgres-s) · size S · milestone M0 · receive-only slice: yes (prerequisite of FND-03)
- **Branch:** `docs/inbox-sp-05-db-role` (PROPOSED) · **Depends on:** PR-01 to PR-03 (per 05's diagram) · **Touches:** `docs/unified-inbox/02-database-and-semantics.md` §0
- **Does:**
  - Answers two questions. Is the role the API connects with the table owner, or does it have `BYPASSRLS`? Can CI run a real Postgres as a plain service container, without Supabase?
  - Uses a throwaway connection, or the platform owner runs the check. Never reads `.env`.
  - Records the answer in `02` §0. Today DB-4 still says "expected", and `ci.yml` has no Postgres service.
- **Not in this PR:** migrations or CI changes (those are FND-03).
- **Blocked by / needs:** a platform owner who can run the role check. D-56: CI has no Postgres service, and the role answer is not recorded yet. This is a fact-finding spike.
- **Tests:** none. Attach the query or the observed result.
- **Done when:** `02` §0 states the answer, and the approach for FND-03 is chosen.
- [ ] Merged

#### PR-06 · SP-09 · Hono raw-body signature check

- **Task:** [SP-09](05-implementation-tasks.md#sp-09--hono-raw-body-signature-check-s) · size S · milestone M0 · receive-only slice: yes (prerequisite of META-02)
- **Branch:** `feat/inbox-sp-09-raw-body-signature` (PROPOSED) · **Depends on:** none (synthetic vector) · **Touches:** `apps/api` test and a small helper
- **Does:**
  - Proves that an HMAC can be verified over the exact request bytes, with Hono 4.13.23. The body is read once, before any JSON parse.
  - Uses a synthetic signature vector. Two assertions: verification passes for the vector, and fails after a one-byte change.
- **Not in this PR:** a route. The same check runs again with the captured SP-01 vector when that exists.
- **Blocked by / needs:** nothing.
- **Tests:** signature correctness (valid vector, one-byte tamper).
- **Done when:** both assertions pass in `apps/api` tests.
- [ ] Merged

#### PR-07 · SP-02 · WhatsApp send, templates and media (spike)

- **Task:** [SP-02](05-implementation-tasks.md#sp-02--whatsapp-send-templates-media-m--outbound-calls-need-only-the-dev-app-token-so-it-can-run-without-a-public-url) · size M · milestone M0 (parallel track) · receive-only slice: no
- **Branch:** `feat/inbox-sp-02-whatsapp-send-fixtures` (PROPOSED) · **Depends on:** PR-04 (dev app and test WABA) · **Touches:** `apps/api/__tests__/fixtures/meta/`, `docs/unified-inbox/03-meta-integration.md` §G
- **Does:**
  - Calls the WhatsApp send, template and media endpoints from a test WABA with the dev app token. Captures the window-expired error, template statuses and paging, media limits, rate-limit headers, and whether an idempotency key or callback echo exists.
  - Commits sanitised error-response fixtures. Records results against G6–G17, G22, G23, G27 and G29 in `03` §G.
  - Pins the Graph version constant value (G22) that META-01 needs.
- **Not in this PR:** product send code.
- **Blocked by / needs:** PR-04 (dev app, PP-6 test assets). Q-2 does not block this spike, because outbound calls need only the dev app token (`06` Q-2).
- **Tests:** fixtures only. CI makes no live Meta calls (`05` rule 11).
- **Done when:** results are in `03` §G; fixtures are committed; Q-META-5 and Q-META-12 are updated.
- [ ] Merged

### M1 — Foundations, plans and roles

#### PR-08 · FND-01 · Unify the API error envelope

- **Task:** [FND-01](05-implementation-tasks.md#fnd-01--unify-the-api-error-envelope-s) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-01-error-envelope` (PROPOSED) · **Depends on:** pre-step (step 1 of M1) · **Touches:** `apps/api/src/modules/auth/**`, `packages/contracts/src/auth.ts`, `packages/api-client/src/errors.ts`
- **Does:**
  - Makes auth validation errors use the nested envelope `{ error: { code, message, fields? } }`, the shape the error handler and client already expect.
  - Aligns error-code casing to lowercase snake_case, without breaking the existing auth screens.
  - Updates `apiErrorSchema` and the auth tests.
- **Not in this PR:** new error codes, or any inbox code.
- **Blocked by / needs:** nothing beyond the pre-step.
- **Tests:** existing auth tests green; a test shows the hc client surfaces `code` for a validation error.
- **Done when:** the nested shape is the only shape the auth routes return, and the tests are green.
- [ ] Merged

#### PR-09 · FND-02 · Env scaffolding for inbox names

- **Task:** [FND-02](05-implementation-tasks.md#fnd-02--env-scaffolding-for-inbox-names-s) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-02-env-names` (PROPOSED) · **Depends on:** none · **Touches:** the zod env schema, `turbo.json`, `.env.example`
- **Does:**
  - Adds the names listed in `01` §5.7 to the zod env schema, `turbo.json` `globalEnv` and `.env.example`. Optional names have the defaults `01` gives.
  - Fails visibly when a feature flag is on and its required names are missing.
- **Not in this PR:** values, secrets or a `.env` file. The `STORAGE_*` names are a conflict (D-26), see below.
- **Blocked by / needs:** D-26: `01` §5.7 lists the `STORAGE_*` names, but API-08 adds them only after Q-31. Default: add them here as optional names with no values.
- **Tests:** env parsing: defaults, required-together pairs, invalid values.
- **Done when:** tests are green; `.env.example` lists every new name with a placeholder only.
- [ ] Merged

#### PR-10 · FND-16 · Contracts: enums, error codes, DTO skeleton

- **Task:** [FND-16](05-implementation-tasks.md#fnd-16--contracts-enums-error-codes-dto-skeleton-s) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-16-contracts` (PROPOSED) · **Depends on:** none · **Touches:** `packages/contracts/src/**`
- **Does:**
  - Adds the enums from `01` §5.5, the error-code union from §5.3 (including `plan_limit_reached`, `feature_not_in_plan` and `invitation_invalid`), and the entitlement key registry from `07` §3.
  - Adds Zod schemas for `Cursor`, `Workspace`, `InboxCounts` and `WindowInfo`, and stubs for the DTOs in §5.4.
  - Keeps `@repo/contracts` free of server and React dependencies.
- **Not in this PR:** route code.
- **Blocked by / needs:** D-17. `01` §5.5 lists `WorkspaceRole` and `MemberRole` with identical values. Decide on one before merge. Default: keep `WorkspaceRole` only.
- **Tests:** schema parse and reject cases; enum values match `01` §5.5.
- **Done when:** tests are green and the role decision is recorded.
- [ ] Merged

#### PR-11 · FND-04 · Secret box (AES-256-GCM envelope)

- **Task:** [FND-04](05-implementation-tasks.md#fnd-04--secret-box-aes-256-gcm-envelope-s) · size S · milestone M1 · receive-only slice: yes (channel tokens)
- **Branch:** `feat/inbox-fnd-04-secret-box` (PROPOSED) · **Depends on:** PR-09 (FND-02) · **Touches:** `apps/api/src/**` (secrets helper), tests
- **Does:**
  - Adds the envelope format `v1.{keyId}.{nonce}.{ciphertext||tag}` in base64url, with a 12-byte random nonce and AAD `workspaceId|table|rowId|column`, using Node `crypto` only.
  - Reads `INBOX_SECRETS_ENCRYPTION_KEY`, `INBOX_SECRETS_KEY_ID` and `INBOX_SECRETS_PREVIOUS_KEYS` so keys can rotate.
- **Not in this PR:** a new dependency, key material in the repository, or a real key. The deployment owner sets the key values later.
- **Blocked by / needs:** PR-09. The deployment owner supplies key values later.
- **Tests:** round-trip; wrong AAD fails; tampered ciphertext fails; previous-key decrypt works; unknown key ID fails; output is never logged.
- **Done when:** all cases pass.
- [ ] Merged

#### PR-12 · FND-03 · Real-Postgres integration test harness

- **Task:** [FND-03](05-implementation-tasks.md#fnd-03--real-postgres-integration-test-harness-m--needs-sp-05) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-03-postgres-harness` (PROPOSED) · **Depends on:** PR-05 (SP-05) · **Touches:** `apps/api/__tests__/utils/`, `.github/workflows/ci.yml`, `apps/api/package.json` (a script for the local command)
- **Does:**
  - Adds test utilities that create a schema per run, apply migrations, and truncate between tests.
  - Adds a CI job with a Postgres service container and a documented local command. The local command needs a new script, which this PR adds to `package.json`.
  - Keeps unit tests database-free. They do not need Redis.
- **Not in this PR:** product tests. One trivial repository test proves the harness works.
- **Blocked by / needs:** PR-05 (D-56: the role answer must be recorded first). CI has no Postgres service today (checked in `ci.yml`).
- **Tests:** one repository test on real Postgres, run in CI.
- **Done when:** CI runs the test green, and the local command is in the PR body.
- [ ] Merged

#### PR-13 · FND-05 · Workspaces and members schema

- **Task:** [FND-05](05-implementation-tasks.md#fnd-05--workspaces-and-members-schema-m) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-05-workspaces-schema` (PROPOSED) · **Depends on:** PR-05 (DB role), PR-12 (FND-03), PR-08 to PR-11 · **Touches:** `packages/database/src/schema/`, Drizzle migration and custom SQL for the audit trigger, tests
- **Does:**
  - Adds `workspaces` and `workspace_members`. `user_id` is a foreign key to `users.id`. A partial unique index allows one active membership per user per workspace. `removed_at` marks removals.
  - Enables RLS with no client policy, and adds a `unique (workspace_id, id)` target for composite keys. Follows `auth.ts` conventions.
  - Adds `audit_events` (`02` §1.5; no foreign key to the workspace, so audit survives teardown) and its append-only trigger, which rejects every UPDATE and DELETE. The trigger is custom SQL (`drizzle-kit generate --custom`). PR-41 later adds the definer-only purge and the retention function.
- **Not in this PR:** `workspaces.billing_account_id` (ENT-01 adds it). No API. No retention function (PR-41).
- **Blocked by / needs:** PR-12 for the constraint tests, PR-05 for the role checks. Review the generated SQL. The audit table must exist before PR-19 and the other audited M1 writes.
- **Tests:** real Postgres: one active membership per user per workspace; role check; timezone default; an UPDATE and a DELETE on `audit_events` both fail.
- **Done when:** migration reviewed; tests green.
- [ ] Merged

#### PR-14 · FND-19 · Roles and permissions registry

- **Task:** [FND-19](05-implementation-tasks.md#fnd-19--roles-and-permissions-registry-s--before-fnd-06) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-19-permissions` (PROPOSED) · **Depends on:** none (must land before PR-18) · **Touches:** `packages/contracts/src/permissions.ts`, tests
- **Does:**
  - Adds the permission keys, the role-to-permission table from `08` §1.1, `canAssignRole` and `canManageMember` from `08` §1.2.
  - Exports `WorkspaceRole`. No code outside contracts compares role names.
- **Not in this PR:** routes or middleware (PR-18).
- **Blocked by / needs:** Q-43 (moderator permissions, whether admins can make admins, whether ownership can be shared). Until answered, the defaults in `08` §1.1–1.2 apply. Q-43 blocks this PR.
- **Tests:** table-driven test of the whole matrix (`08` §2 case 1); assignment rules (`08` §2 cases 3, 4, 5).
- **Done when:** matrix and assignment tests are green.
- [ ] Merged

#### PR-15 · ENT-01 · Billing and plan schema

- **Task:** [ENT-01](05-implementation-tasks.md#ent-01--billing-and-plan-schema-m--after-fnd-05) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-ent-01-billing-schema` (PROPOSED) · **Depends on:** PR-13 (FND-05) · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds `billing_accounts`, `plans`, `plan_entitlements`, `subscriptions` and `entitlement_overrides`, with RLS enabled and no client policy.
  - Adds partial unique indexes (one default plan; one current subscription per account), and a nulls-not-distinct unique on overrides.
  - Adds `workspaces.billing_account_id` (not null, foreign key, index) and the override `workspace_id` foreign key. Both need FND-05.
- **Not in this PR:** plan values and routes (`07` §4).
- **Blocked by / needs:** PR-13. Assumes `workspaces` has no rows when this migration runs (D-14). `07` is untracked in git (D-40), and its open assumptions apply (D-49).
- **Tests:** real Postgres: one current subscription per account; one default plan; `(code, version)` unique; override uniqueness with a null workspace.
- **Done when:** SQL reviewed; tests green.
- [ ] Merged

#### PR-16 · ENT-02 · Registry, resolver and enforcement helpers

- **Task:** [ENT-02](05-implementation-tasks.md#ent-02--registry-resolver-and-enforcement-helpers-m) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-ent-02-entitlements` (PROPOSED) · **Depends on:** PR-15 (ENT-01) · **Touches:** `packages/contracts`, `apps/api/src/modules/entitlements/`, tests
- **Does:**
  - Adds `resolveEntitlements`, `assertEntitled`, `assertWithinLimit`, `assertWithinAccountLimit` and `countAccountUsage` (keyed by billing account, for `workspaces.max`), and `ensureBillingAccount(tx, userId)`, which creates the account and its first subscription when missing.
  - Maps `PlanLimitReachedError` and `FeatureNotInPlanError` to 403 `plan_limit_reached` and 403 `feature_not_in_plan`. Adds per-key usage counters as small repository functions, with the tenant ID first.
- **Not in this PR:** admin routes (PR-21), the plan read API (PR-20), UI.
- **Blocked by / needs:** PR-15. D-27: `05` says `ensureBillingAccount` creates a "default-plan subscription". `07` A8 says a trial plan is assigned when `signup.trialPlan` is set (Q-38). Settle the wording before merge. D-33 (no suspension error code) and D-34 (`orders.max` and `products.max` have no enforcing task) also apply.
- **Tests:** real Postgres: `07` §8 cases 2, 3, 5, 6, 7, 12, 15 (parallel creates, lock order, null and zero limits, overrides, suspended).
- **Done when:** those cases pass.
- [ ] Merged

#### PR-17 · ENT-07 · Plan catalogue config and sync script

- **Task:** [ENT-07](05-implementation-tasks.md#ent-07--plan-catalogue-config-and-sync-script-m--needs-ent-01) · size M · milestone M1 · receive-only slice: yes (a default plan must exist) · position PROPOSED (D-25)
- **Branch:** `feat/inbox-ent-07-plan-catalogue` (PROPOSED) · **Depends on:** PR-15 (ENT-01), PR-16 (registry, ASSUMED) · **Touches:** `apps/api/src/modules/entitlements/plansCatalogue.ts`, the sync script, `apps/api/package.json`
- **Does:**
  - The catalogue `plansCatalogue.ts` already exists with dummy dev values (free, basic, pro). This PR adds Zod validation of it: signup switches, plans, entitlements with `period` and `anchor`, and `trialDays`.
  - Adds startup validation: registry keys, periods, one default plan, and a trial plan that has `trialDays`.
  - Adds the sync script that `05` names `plans:sync`. It is dry run by default, with `--apply` and `--move-subscribers <code>`. The script does not exist yet.
- **Not in this PR:** real plan numbers. The file carries dummy dev values. `--apply` does not refuse them, so a release check must block production `--apply` until Q-35b (A13, D-53).
- **Blocked by / needs:** Q-35b (real values, needed before production `--apply` only; dev runs on the dummy values; D-53). Q-37 and Q-38 (defaults in `07`). Moved before PR-19 (D-25) because FND-07 needs a default plan at runtime.
- **Tests:** real Postgres: `07` §8 cases 17 and 18; idempotent re-run; a retired plan stays assignable only to existing subscribers; `--move-subscribers` ends the old row and inserts a new one, deleting nothing; the dummy catalogue passes startup validation.
- **Done when:** dry run and apply behave as specified in the tests.
- [ ] Merged

#### PR-18 · FND-06 · requireAuth and requireWorkspace middleware

- **Task:** [FND-06](05-implementation-tasks.md#fnd-06--requireauth-and-requireworkspace-middleware-m) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-06-require-workspace` (PROPOSED) · **Depends on:** PR-14 (FND-19), PR-16 (ENT-02) · **Touches:** `apps/api/src/middleware/`, tests
- **Does:**
  - `requireAuth` reads the Better Auth session with cookie cache and refresh disabled, and requires a verified email, as the admin route does (Q-DB-4).
  - `requireWorkspace` loads membership and role from `workspace_members` where `removed_at` is null. It ignores any client ID except the path parameter. A non-member or unknown workspace gets 404 `workspace_not_found`. `requirePermission(key)` gives 403 `forbidden`.
  - Applies two separate gates (Q-47). The pilot gate `INBOX_ENABLED_WORKSPACES` gives 404. The plan flag `inbox.enabled` gives 403 `feature_not_in_plan` on inbox write routes only, checked per route with `assertEntitled`, not inside `requireWorkspace`. Reads are not gated by it (`07` §5.3).
- **Not in this PR:** business routes. Responses use `Cache-Control: private, no-store`.
- **Blocked by / needs:** PR-14 and PR-16. Q-DB-4 default applies.
- **Tests:** unauthenticated, unverified, non-member, removed member, wrong role, pilot gate off (404), plan flag off on a write route (403 `feature_not_in_plan`) while the read returns 200, cache header.
- **Done when:** all cases pass.
- [ ] Merged

#### PR-19 · FND-07 · Workspaces API

- **Task:** [FND-07](05-implementation-tasks.md#fnd-07--workspaces-api-m) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-07-workspaces-api` (PROPOSED) · **Depends on:** PR-13 (FND-05, audit table), PR-18 (FND-06), PR-16 (ENT-02), PR-17 (ENT-07) · **Touches:** `apps/api/src/modules/workspaces/`, `packages/contracts`, tests
- **Does:**
  - Adds `GET /api/workspaces` (selector, with `timezone` and the caller's `role`), `POST /api/workspaces` (the creator becomes owner, in one transaction), and `GET …/members`.
  - `POST` creates the billing account if missing, locks the account (no workspace lock: the row does not exist yet), and calls `assertWithinAccountLimit(workspaces.max)` in the same transaction. The same transaction inserts the workspace, the creator's owner membership and the `workspace.created` audit row (`audit_events`, PR-13).
  - Keeps the invariant that a workspace always has at least one active owner, enforced with a row lock.
- **Not in this PR:** invitations, role changes and settings (PR-31).
- **Blocked by / needs:** D-27 (default plan vs trial). Q-22 and Q-DB-19 (D-47): whether creation asks for a timezone. Default is `Asia/Kolkata`.
- **Tests:** create makes the caller owner; list shows only my workspaces; cross-workspace access returns 404.
- **Done when:** tests are green.
- [ ] Merged

#### PR-20 · ENT-03 · Plan read API

- **Task:** [ENT-03](05-implementation-tasks.md#ent-03--plan-read-api-s) · size S · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-ent-03-plan-read` (PROPOSED) · **Depends on:** PR-18 (FND-06) · **Touches:** `apps/api/src/modules/entitlements/`, tests
- **Does:**
  - Adds `GET /api/workspaces/:workspaceId/plan`, and a `plan` summary on `GET /api/workspaces`. Responses use `Cache-Control: private, no-store`.
- **Not in this PR:** writes of any kind.
- **Blocked by / needs:** A17: the status values and the summary shape were chosen by the author, not taken from a source. Confirm before merge.
- **Tests:** usage matches live counts; non-member gets 404; over-limit flag after a downgrade (`07` §8 case 9).
- **Done when:** tests are green.
- [ ] Merged

#### PR-21 · ENT-04 · Admin account, subscription and override API

- **Task:** [ENT-04](05-implementation-tasks.md#ent-04--admin-account-subscription-and-override-api-m) · size M · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-ent-04-admin-api` (PROPOSED) · **Depends on:** PR-13 (audit table), PR-16 (ENT-02) · **Touches:** `apps/api/src/modules/auth/` admin module, `apps/api/src/modules/entitlements/`, tests
- **Does:**
  - Adds the platform-admin routes in `07` §6.2 under the existing admin module (`/api/auth/admin`, A15): read-only catalogue, account lookup by owner email, assign a subscription by plan code or version (optional trial), suspend and reactivate, and overrides with a reason and an expiry.
  - Writes one `audit_events` row per write, with IDs and keys only.
- **Not in this PR:** any route that creates or edits plans (EN-11).
- **Blocked by / needs:** A9 (override reason maximum is `<REASON_MAX_TBD>`), A16 (existing error codes reused). D-33 (no suspension error code) and D-34 (`orders.max` and `products.max` have no enforcing task) also apply.
- **Tests:** non-admin gets 403; subscription history kept; two current subscriptions impossible; trial sets `trial_ends_at`; audit rows written; a retired plan cannot be assigned.
- **Done when:** tests are green.
- [ ] Merged

#### PR-22 · FND-08 · api-client: centralised auth and errors

- **Task:** [FND-08](05-implementation-tasks.md#fnd-08--api-client-centralised-auth-and-errors-sm) · size S/M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-08-api-client` (PROPOSED) · **Depends on:** PR-19 (FND-07), PR-08 (FND-01) · **Touches:** `packages/api-client/src/**`, `apps/expo/src/app/_layout.tsx`
- **Does:**
  - Moves the custom fetch out of `apps/expo/src/app/_layout.tsx` and behind an api-client option. Web sends `credentials: include`; native sends the `Cookie` from the auth client. Behaviour does not change (DEC-B).
  - Adds a 401 handler that re-checks the session once, and keeps `ApiError` mapping.
- **Not in this PR:** inbox hooks (PR-62).
- **Blocked by / needs:** nothing beyond PR-19 and PR-08.
- **Tests:** transport selection per platform (mocked); error mapping for the nested envelope.
- **Done when:** tests are green; web and native sign-in checked in a development build.
- [ ] Merged

#### PR-23 · FND-09 · Theme tokens and contrast

- **Task:** [FND-09](05-implementation-tasks.md#fnd-09--theme-tokens-and-contrast-s) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-09-theme-tokens` (PROPOSED) · **Depends on:** D-08, D-29 · **Touches:** `packages/theme/**`
- **Does:**
  - Adds the tokens `inputBorder`, `primarySubtle`, `onPrimarySubtle`, `lavenderBackground`, `privateNoteSurface`, `privateNoteBorder`, `noteSurface`, `unreadBadge`, `onUnreadBadge`, `channelInstagram`, `channelWhatsApp` and `overlay`, in light and dark.
  - Fixes `focus` (2.98:1 in light, below 3:1) and the input border (1.31:1).
- **Not in this PR:** colour values taken from mockup pixels. The `04` §3 names are used; values come from the designer.
- **Blocked by / needs:** D-08 (Q-FE-8 and Q-19: design sign-off on values and pane widths). D-29 (which styling library the tokens feed).
- **Tests:** theme parity (every light key has a dark key); contrast assertions for the stated pairs.
- **Done when:** parity and contrast tests are green, and the values are signed off.
- [ ] Merged

#### PR-24 · FND-10 · UI primitives, batch 1

- **Task:** [FND-10](05-implementation-tasks.md#fnd-10--fnd-11--fnd-12--ui-primitives-three-batches-m--m--l) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-10-primitives-a` (PROPOSED) · **Depends on:** PR-23 (FND-09), D-29 · **Touches:** `packages/ui/src/**`, tests
- **Does:**
  - Adds `Avatar`, `ChannelBadge`, `Badge`, `Chip`, `Skeleton` and `SkeletonRow`, `EmptyState`, and `Toast` with `ToastProvider`. Reuses the existing `Banner` from `@repo/ui`.
  - `Avatar` has no presence prop. No web-only libraries. No web-only shadcn components in native code.
- **Not in this PR:** screens.
- **Blocked by / needs:** PR-23; D-29. Conflict: 04 FE-D4 and 05 say NativeWind `className`, while `04` §0 and T-001 describe Unistyles.
- **Tests (RNTL):** render; accessibility labels and roles; states; 44 pt targets.
- **Done when:** tests green; `pnpm export:web` passes.
- [ ] Merged

#### PR-25 · FND-11 · UI primitives, batch 2

- **Task:** [FND-11](05-implementation-tasks.md#fnd-10--fnd-11--fnd-12--ui-primitives-three-batches-m--m--l) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-11-primitives-b` (PROPOSED) · **Depends on:** PR-23 (FND-09) · **Touches:** `packages/ui/src/**`, tests
- **Does:**
  - Adds `Segmented` (a tablist with roving focus on web), `SearchInput`, `ListRow` and `PaneLayout`. Reuses `IconButton` (44 pt minimum target and a required label).
- **Not in this PR:** route code.
- **Blocked by / needs:** PR-23; SP-08 (PR-28) for the roving-focus and keyboard behaviour.
- **Tests:** as PR-24, plus keyboard behaviour for the tablist.
- **Done when:** tests are green.
- [ ] Merged

#### PR-26 · FND-12 · UI primitives, batch 3

- **Task:** [FND-12](05-implementation-tasks.md#fnd-10--fnd-11--fnd-12--ui-primitives-three-batches-m--m--l) · size L · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-12-primitives-c` (PROPOSED) · **Depends on:** PR-23 (FND-09) · **Touches:** `packages/ui/src/**`, tests
- **Does:**
  - Adds `Modal`, `BottomSheet`, `Menu`, `DividerHandle` and `FloatingBottomNav`, with focus management, Escape on web, and Android back.
  - `DividerHandle` follows `AGENTS.md` §7: a single chevron, with open and closed states.
- **Not in this PR:** the customer panel content (PR-77).
- **Blocked by / needs:** PR-23; SP-08 (R4 in `04` §10: focus on RN Web modals).
- **Tests:** as PR-24, plus focus return and Escape on web.
- **Done when:** tests are green; a manual web check of focus order is recorded.
- [ ] Merged

#### PR-27 · FND-14 · Query client policy

- **Task:** [FND-14](05-implementation-tasks.md#fnd-14--query-client-policy-s) · size S · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-14-query-policy` (PROPOSED) · **Depends on:** none (FND-13 tests need it) · **Touches:** `apps/expo/src/**` query setup, tests
- **Does:**
  - Retries only network errors and 5xx, not 4xx except 429. Ties `focusManager` to AppState on native and to visibility on web, and `onlineManager` to a network source.
  - Clears queries on logout and on workspace switch. Errors are never cached as data.
- **Not in this PR:** screens.
- **Blocked by / needs:** a dependency check before adding `expo-network`. `04` §0 lists it as not installed.
- **Tests:** retry predicate; clear on switch; focus triggers refetch.
- **Done when:** tests are green.
- [ ] Merged

#### PR-28 · SP-08 · Layout, list and accessibility spike (gap: no task in 05)

- **Task:** SP-08 (no task in 05; flagged gap, see §7 D-13) · size not given (PROPOSED M) · milestone M1 · receive-only slice: yes (UI-06 needs it)
- **Branch:** `docs/inbox-sp-08-layout-spike` (PROPOSED) · **Depends on:** PR-22, PR-23 (a shell to test) · **Touches:** a throwaway branch for the spike; `docs/unified-inbox/04-frontend.md` §10
- **Does:**
  - Runs the layout spike from `04` §10: navigator swap at the breakpoint, static export without a navigator before the breakpoint is known, and tab, filter and scroll survival.
  - Then runs the list and accessibility spike: `FlatList` against FlashList, `maxPages` eviction, inverted list, and RN Web keyboard and focus. Results go into `04` §10.
- **Not in this PR:** product screens. FlashList is added only if the list tests fail (`04` FE-D7).
- **Blocked by / needs:** a development build on iOS, Android and web. Owner: frontend lead (no decision ID).
- **Tests:** spike results and test notes in the PR body.
- **Done when:** `04` §10 records the results, so UI-06 can cite them.
- [ ] Merged

#### PR-29 · FND-13 · App shell, workspace route group and workspace context

- **Task:** [FND-13](05-implementation-tasks.md#fnd-13--app-shell-workspace-route-group-workspace-context-m) · size M · milestone M1 · receive-only slice: yes
- **Branch:** `feat/inbox-fnd-13-shell` (PROPOSED) · **Depends on:** PR-19 (FND-07), PR-22 (FND-08), PR-27 (FND-14), PR-28 (SP-08) · **Touches:** `apps/expo/src/app/(workspace)/`, `packages/ui` shell parts, tests
- **Does:**
  - Adds the `(workspace)` layout under the existing `Stack.Protected`, and a workspace context: the selected workspace comes from `GET /api/workspaces` and is persisted per user.
  - Shows the sidebar on web and tablet, and the floating bottom nav on mobile. Only built modules appear. Replaces template residue (not-found copy, scheme and bundle placeholders).
- **Not in this PR:** More menu items for modules that are not built.
- **Blocked by / needs:** Q-18 (built modules only; keep the iPad lock; sidebar behind a toggle). Defaults are in `06`; Q-FE-2 and Q-FE-3 in `04` §12 agree.
- **Tests:** guard behaviour; a workspace switch clears queries whose key[2] differs.
- **Done when:** tests are green; `pnpm export:web` passes.
- [ ] Merged

#### PR-30 · FND-15 · Lint boundaries and architecture tests

- **Task:** [FND-15](05-implementation-tasks.md#fnd-15--lint-boundaries-and-architecture-tests-s) · size S · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-fnd-15-boundaries` (PROPOSED) · **Depends on:** none (any point in M1) · **Touches:** `eslint.config.mjs`, `scripts/__tests__/architecture.test.mjs`
- **Does:**
  - Adds ESLint boundaries so `@repo/inbox` cannot import `@repo/database`, `@repo/api` or `apps/**`, and so `modules/inbox/**` cannot import `integrations/metaNative/**`.
  - Adds an architecture test that forbids role-name comparisons outside `@repo/contracts` `permissions.ts` (`08` §3).
- **Not in this PR:** feature code.
- **Blocked by / needs:** nothing strict.
- **Tests:** a deliberate violation fails lint and the architecture test. Document the rule in the PR.
- **Done when:** `pnpm lint:root` and `pnpm test:scripts` pass with the new rules.
- [ ] Merged

#### PR-31 · FND-17 · Invitations, members and workspace settings

- **Task:** [FND-17](05-implementation-tasks.md#fnd-17--invitations-members-management-and-workspace-settings-m) · size M · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-fnd-17-invitations` (PROPOSED) · **Depends on:** PR-19 (FND-07), PR-16 (ENT-02) · **Touches:** `apps/api/src/modules/workspaces/`, `apps/api/src/modules/mail/`, tests
- **Does:**
  - Adds `workspace_invitations`. The token is 32 random bytes, and only its SHA-256 is stored. Adds `POST`, `GET` and `DELETE` invitations, and `POST /api/workspaces/invitations/accept` (verified session, email must match, one transaction).
  - Adds member changes and leave, with the last-owner rule under a workspace row lock, and `PATCH /api/workspaces/:workspaceId` for name and timezone. Writes audit rows with IDs only. Limits invitations per workspace per hour with the existing Redis limiter.
  - Adds the invitation email template to the mail module. The link is never logged.
- **Not in this PR:** screens (PR-32).
- **Blocked by / needs:** Q-32 (template name; coded now, not a blocker). Q-43 (role rules). Seven-day expiry is the default.
- **Tests (real Postgres):** invite then accept; expired, revoked, reused and wrong-email tokens return 404 `invitation_invalid`; one pending invite per email; role assignment per `08` §1.2; removing the last owner refused; a removed member is reactivated by a new invite; an agent cannot invite; no token or email in logs.
- **Done when:** tests are green.
- [ ] Merged

#### PR-32 · FND-18 · Workspace onboarding and members screens

- **Task:** [FND-18](05-implementation-tasks.md#fnd-18--workspace-onboarding-and-members-screens-m) · size M · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-fnd-18-onboarding-screens` (PROPOSED) · **Depends on:** PR-31 (FND-17), PR-29 (FND-13) · **Touches:** `apps/expo/src/app/workspace/`, `apps/expo/src/app/(workspace)/settings/`, `@repo/inbox` strings
- **Does:**
  - Adds the create-workspace screen (first run and switcher), the accept-invitation screen (signed-out users sign in and come back), the members screen (role change, removal, invite form, pending list), and the switcher. Routes come from `04` §2.
  - Copy goes through a typed strings module (Q-24: English only).
- **Not in this PR:** role rules in the client beyond hiding controls. The server decides.
- **Blocked by / needs:** PR-31 and PR-29.
- **Tests (RNTL):** first-run redirect to create; invalid token shows the neutral message; role-gated controls hidden for agents; 44 pt targets and labels.
- **Done when:** tests are green.
- [ ] Merged

#### PR-33 · ENT-05 · App plan context and limit prompts

- **Task:** [ENT-05](05-implementation-tasks.md#ent-05--app-plan-context-and-limit-prompts-m--needs-fnd-13-ent-03) · size M · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-ent-05-plan-context` (PROPOSED) · **Depends on:** PR-29 (FND-13), PR-20 (ENT-03) · **Touches:** `apps/expo/src/**`, `@repo/contracts` (if needed), tests
- **Does:**
  - Loads the plan into workspace context, adds `usePlanLimit(key)`, disabled-with-reason create buttons, a plan and usage screen, and an over-limit banner. Refetches after create, invite and connect.
  - Handles server `plan_limit_reached` and `feature_not_in_plan` wherever a create can fail.
- **Not in this PR:** any upgrade UI (Q-40).
- **Blocked by / needs:** Q-40 (upgrade path to be discussed later).
- **Tests (RNTL):** at-limit button disabled with a reason; a flag-off feature shows a "not in your plan" note; a server 403 shows the same prompt; over-limit banner.
- **Done when:** tests are green.
- [ ] Merged

#### PR-34 · ENT-06 · Admin screens

- **Task:** [ENT-06](05-implementation-tasks.md#ent-06--admin-screens-m--needs-ent-04) · size M · milestone M1 · receive-only slice: no
- **Branch:** `feat/inbox-ent-06-admin-screens` (PROPOSED) · **Depends on:** PR-21 (ENT-04) · **Touches:** `apps/expo/src/app/admin/`, tests
- **Does:**
  - Adds, under the existing admin route: a read-only plan list, account lookup by owner email, assign plan or trial, overrides, and suspend.
- **Not in this PR:** any server rule. The client admin check is only a convenience; the server decides.
- **Blocked by / needs:** PR-21.
- **Tests (RNTL):** non-admin cannot reach the route; assign-plan flow; override form validation.
- **Done when:** tests are green.
- [ ] Merged

### M2 — Data and rules

#### PR-35 · DB-01 · Channels, credentials and templates

- **Task:** [DB-01](05-implementation-tasks.md#db-01--channels-credentials-templates-m) · size M · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-01-channels-schema` (PROPOSED) · **Depends on:** PR-13 (FND-05), PR-11 (FND-04) · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds `inbox_channels` (unique on channel type and provider identity reference across the whole installation), `inbox_channel_credentials` (token envelope, one row per channel, deleted on disconnect), and `whatsapp_templates` (unique per channel, name and language).
  - Stores provider IDs as text (`03` H10).
- **Not in this PR:** the connect flow, routes, or any token returned to a client.
- **Blocked by / needs:** D-18. `03` H11 says a disconnected identity's release belongs to `02`, but `02` has no such rule. Default: an identity bound to another workspace is refused with no tenant detail, and release is not defined yet.
- **Tests:** a number cannot be claimed by two workspaces; credentials are deleted on disconnect; template uniqueness.
- **Done when:** migration reviewed; tests green.
- [ ] Merged

#### PR-36 · DB-07 · Repository conventions and cross-tenant test kit

- **Task:** [DB-07](05-implementation-tasks.md#db-07--repository-conventions-and-cross-tenant-test-kit-s) · size S · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-07-repository-kit` (PROPOSED) · **Depends on:** PR-35 (first repository), PR-12 (harness) · **Touches:** `apps/api/src/modules/inbox/repository/`, test utilities
- **Does:**
  - Sets up `modules/inbox/repository/*`, with `workspaceId` as the first parameter of every function.
  - Adds a reusable fixture that creates two workspaces and asserts that a function returns nothing, or 404, across them. The first repository is channels (05 does not say which comes first; PROPOSED).
- **Not in this PR:** more repositories.
- **Blocked by / needs:** the guard mechanism is open. PROPOSED: a test scan now, a lint rule later through the FND-15 boundaries.
- **Tests:** the kit is used by the channel repository; the guard fails on a deliberate query without `workspaceId`.
- **Done when:** the kit is documented in the PR and used by the first repository.
- [ ] Merged

#### PR-37 · DB-02 · Contacts, aliases and customer slice

- **Task:** [DB-02](05-implementation-tasks.md#db-02--contacts-aliases-customer-slice-m) · size M · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-02-contacts-schema` (PROPOSED) · **Depends on:** PR-35, PR-36 · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds `inbox_contacts` (unique on workspace, channel and identity reference; composite target for the conversation foreign key), `inbox_contact_aliases`, `customers`, `tags`, `customer_tags`, and `customer_notes`.
  - Phone is unique per workspace on customers. Email is not unique (Q-DB-14).
- **Not in this PR:** matching or linking logic. Customer links are explicit only (`01` DEC-7, `03` H44).
- **Blocked by / needs:** nothing beyond PR-35 and PR-36.
- **Tests:** the same phone on two channels is two contacts; alias uniqueness; link check constraint; tag uniqueness by name key.
- **Done when:** tests green.
- [ ] Merged

#### PR-38 · DB-03 · Conversations, messages, attachments and sequence

- **Task:** [DB-03](05-implementation-tasks.md#db-03--conversations-messages-attachments-sequence-l) · size L · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-03-conversations-schema` (PROPOSED) · **Depends on:** PR-37 · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds the `inbox_item_seq` sequence; `inbox_conversations` (unique on workspace, channel and contact; a check that `needs_action` matches its derivation; indexes for every list and tab).
  - Adds `inbox_messages` (unique `seq`; text provider IDs; the dedupe key `(workspace_id, channel_id, provider_message_id, provider_part_index)`; unique `client_message_id`; checks on direction, origin, private flag and delivery) and `inbox_message_attachments`.
- **Not in this PR:** writer logic (PR-44, PR-45).
- **Blocked by / needs:** PR-37. D-28: `02` §6 says SP-06 blocks the §1.4 indexes, but SP-06 is scheduled in REL-03. The indexes here are provisional until measured.
- **Tests:** every check constraint; a contact from channel A cannot be used in a conversation on channel B (composite foreign key); a duplicate provider ID and part index is rejected; multiple cards and a replay produce one row per array entry.
- **Done when:** every check is tested; the index list is reviewed against `02` §1.4.
- [ ] Merged

#### PR-39 · DB-04 · Reads, timeline events and quick replies

- **Task:** [DB-04](05-implementation-tasks.md#db-04--reads-timeline-events-quick-replies-s) · size S · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-04-reads-schema` (PROPOSED) · **Depends on:** PR-38 · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds `inbox_conversation_reads` (one row per member and conversation, with no default cursor), `conversation_timeline_events` (shares `seq`), and `quick_replies` (shortcut format check).
- **Not in this PR:** routes or UI.
- **Blocked by / needs:** PR-38.
- **Tests:** unique per member and conversation; shortcut format check.
- **Done when:** tests green.
- [ ] Merged

#### PR-40 · DB-05 · Receipts, outbox, connect attempts, uploads and erasure

- **Task:** [DB-05](05-implementation-tasks.md#db-05--receipts-outbox-connect-attempts-uploads-erasure-m) · size M · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-db-05-receipts-outbox-schema` (PROPOSED) · **Depends on:** PR-38 · **Touches:** `packages/database/src/schema/`, migration, tests
- **Does:**
  - Adds `inbox_webhook_events` (unique idempotency key; partial indexes for the drain), `inbox_outbox` (unique `client_message_id`; one send per message), `inbox_connect_attempts` (hash only), `inbox_attachment_uploads` and `inbox_erasure_requests`. (`audit_events` moved to PR-13.)
- **Not in this PR:** loop code (PR-54, PR-70).
- **Blocked by / needs:** PR-38. Retention periods are proposals (Q-DB-13, Q-META-9, Q-13; D-41 is the open follow-up).
- **Tests:** the drain index is used (checked with `EXPLAIN` in a test); outbox checks; a connect-ticket single-use update affects exactly one row.
- **Done when:** SQL reviewed; tests green.
- [ ] Merged

#### PR-41 · DB-06 · Custom migrations

- **Task:** [DB-06](05-implementation-tasks.md#db-06--custom-migrations-s) · size S · milestone M2 · receive-only slice: yes (search)
- **Branch:** `feat/inbox-db-06-custom-sql` (PROPOSED) · **Depends on:** PR-13 (audit table and trigger), PR-38 (`search_text`), PR-05 (role check) · **Touches:** migration (custom SQL), tests
- **Does:**
  - Enables `pg_trgm` and adds a GIN index on `search_text`.
  - Replaces the `audit_events` trigger function created in PR-13 (which rejects every UPDATE and DELETE) with the definer-only purge exception, and adds a restricted retention function (`02` §1.5).
- **Not in this PR:** any other custom SQL. Custom SQL is generated with `drizzle-kit generate --custom` only (`05` rule 5).
- **Blocked by / needs:** PR-13; PR-05 for the role test; SP-06 for index evidence (D-28).
- **Tests:** the API role cannot update, delete or execute the retention function; the scheduler removes only rows older than one year; the trigram index exists; the migration applies to a clean database and is idempotent in CI.
- **Done when:** tests green.
- [ ] Merged

#### PR-42 · PRJ-01 · Pure rules: status rank, window, preview, search text

- **Task:** [PRJ-01](05-implementation-tasks.md#prj-01--pure-rules-status-rank-window-preview-search-text-m) · size M · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-prj-01-pure-rules` (PROPOSED) · **Depends on:** none technically (see note) · **Touches:** `apps/api/src/modules/inbox/projection/`, tests
- **Does:**
  - Adds `statusRank.ts`, `window.ts`, `preview.ts` and `searchText.ts`, exactly as `02` §2.6–2.8: provider-time anchoring with the safety margin, failed-status rules, and normalisation (NFKD, marks removed).
- **Not in this PR:** database access. These are pure functions.
- **Blocked by / needs:** nothing technical. `05`'s appendix lists PRJ after DB, but these functions do not touch the database, so they could start earlier (PROPOSED). Clock-skew tolerance is 300 seconds (Q-DB-11).
- **Tests:** table-driven catalogue cases 16–28 and 60–63 (`02` §4), written test first.
- **Done when:** all catalogue cases pass.
- [ ] Merged

#### PR-43 · PRJ-02 · Pure rules: Needs Action and unread

- **Task:** [PRJ-02](05-implementation-tasks.md#prj-02--pure-rules-needs-action-and-unread-s) · size S · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-prj-02-needs-action-unread` (PROPOSED) · **Depends on:** PR-42 · **Touches:** `apps/api/src/modules/inbox/projection/`, tests
- **Does:**
  - Adds `needsAction.ts` and `unread.ts` as `02` §2.4–2.5: cursor comparison, baseline `greatest(joined_at, connected_at)`, the mark-read and mark-unread cut, and the cap of 100.
- **Not in this PR:** database writes.
- **Blocked by / needs:** Q-10 (a template send counts as an answer; default yes). Q-DB-5 and Q-DB-6 (a seller reply reopens; a template clears Needs Action; defaults in `02` §7).
- **Tests:** catalogue cases 9–15 and 40–55.
- **Done when:** tests green.
- [ ] Merged

#### PR-44 · PRJ-03 · Inbound write transaction

- **Task:** [PRJ-03](05-implementation-tasks.md#prj-03--inbound-write-transaction-l) · size L · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-prj-03-inbound-write` (PROPOSED) · **Depends on:** PR-43, PR-40, PR-37, PR-38 · **Touches:** `apps/api/src/modules/inbox/` service and repository, tests
- **Does:**
  - Implements the inbound branch of `02` §2.1 in one transaction, with no network I/O. Locks the channel; checks every sender reference across identity and alias; holds collisions or a changed WhatsApp `from` for review; stores missing aliases under the same lock.
  - Inserts the conversation with `ON CONFLICT`, takes `SELECT … FOR UPDATE`, checks for a duplicate, then allocates `seq` after the lock. Inserts the message, applies the rules (last incoming, reopen, Needs Action, preview, sort time, search text), bumps versions only on change, and marks the receipt done.
- **Not in this PR:** outbound writes (PR-45), loops (PR-54).
- **Blocked by / needs:** Q-DB-8 (write a "reopened by customer message" event; default yes).
- **Tests (real Postgres):** catalogue 1–8 and 11–12; a duplicate inbound is a no-op; concurrent first messages create one contact and one conversation; racing alias and identity writes, and conflicts across `from`, `user_id` and `parent_user_id`, hold the receipt without choosing a contact; a rolled-back `seq` leaves no dedupe key.
- **Done when:** all tests green on real Postgres.
- [ ] Merged

#### PR-45 · PRJ-04 · Outbound write path and send gates

- **Task:** [PRJ-04](05-implementation-tasks.md#prj-04--outbound-write-path-and-send-gates-m) · size M · milestone M2 · receive-only slice: yes (see §5 note)
- **Branch:** `feat/inbox-prj-04-outbound-write` (PROPOSED) · **Depends on:** PR-40, PR-42 · **Touches:** `apps/api/src/modules/inbox/` service and repository, tests
- **Does:**
  - Implements the outbound branch of `02` §2.1 and flow F2: checks replay by `clientMessageId` and request hash; applies the gates only to new writes. For a provider send the gates are connection, window and approved template.
  - Inserts the message and its hash in one transaction, with an outbox row only for provider sends. A private note never gets an outbox row. Replay records expire together (`02` §1.5).
- **Not in this PR:** the HTTP route (PR-67), the Graph call (PR-70).
- **Blocked by / needs:** Q-15 (no automatic resend; default), Q-17 (composer clears on tap; server restores only on a pre-queue rejection).
- **Tests:** catalogue cases 29–39.
- **Done when:** tests green.
- [ ] Merged

#### PR-46 · PRJ-05 · Commands: resolve, reopen, Needs Action, read, unread

- **Task:** [PRJ-05](05-implementation-tasks.md#prj-05--commands-resolve-reopen-needs-action-read-unread-m) · size M · milestone M2 · receive-only slice: yes (mark-read keeps unread honest)
- **Branch:** `feat/inbox-prj-05-commands` (PROPOSED) · **Depends on:** PR-43, PR-39 · **Touches:** `apps/api/src/modules/inbox/` service and repository, tests
- **Does:**
  - Implements the command tables of `02` §2.4–2.5: resolve (writes `needs_action_cleared_through_seq` and clears the manual flag), reopen, Needs Action (422 when resolved), mark read (`open` or `arrival`, with the `throughMessageId` ownership check returning `message_not_found`), and mark unread (the cut, with a concurrent-safe upsert).
- **Not in this PR:** HTTP routes (PR-59).
- **Blocked by / needs:** Q-11 (Snooze and Pending are schema only in P0).
- **Tests:** catalogue cases 9–15 and 40–48.
- **Done when:** tests green.
- [ ] Merged

#### PR-47 · PRJ-06 · List, tabs, counts and search (keyset)

- **Task:** [PRJ-06](05-implementation-tasks.md#prj-06--list-tabs-counts-search-keyset-l) · size L · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-prj-06-list-queries` (PROPOSED) · **Depends on:** PR-42, PR-43, PR-39, PR-41 · **Touches:** `apps/api/src/modules/inbox/` queries, tests
- **Does:**
  - Implements `02` §2.9–2.10: predicates chosen in code to match partial indexes; the two-arm unread query; counts in one statement with caps of 100; keyset paging on `(sort_at, id)`.
  - Filters on `channelId` and dates in the workspace timezone; other filters return 422. Search needs 3–100 characters, escaping, the ORM only, and no raw SQL.
- **Not in this PR:** routes (PR-58).
- **Blocked by / needs:** SP-06 for measured plans (REL-03, D-28). Q-26 (pilot-scale volume is the default).
- **Tests:** catalogue cases 56–63; pages have no duplicates or gaps; `EXPLAIN` checks for the main queries on a seeded dataset (small in CI, full scale in REL-03).
- **Done when:** tests green.
- [ ] Merged

#### PR-48 · PRJ-07 · Timeline query

- **Task:** [PRJ-07](05-implementation-tasks.md#prj-07--timeline-query-s) · size S · milestone M2 · receive-only slice: yes
- **Branch:** `feat/inbox-prj-07-timeline` (PROPOSED) · **Depends on:** PR-38, PR-39, PR-40; PR-45 for the abandoned-send projection (ASSUMED: inbound-only data does not need it at runtime) · **Touches:** `apps/api/src/modules/inbox/` queries, tests
- **Does:**
  - Implements `02` §2.11: two indexed arms ordered by `seq`, keyset `{ s: seq }`.
  - Hydrates the retained `sendAbandoned` projection so "Delivery unconfirmed" still shows after the outbox is purged, independently of the outbox.
- **Not in this PR:** the HTTP route (PR-59).
- **Blocked by / needs:** PR-45 for the abandoned-send shape (see above).
- **Tests:** catalogue cases 7 and 36; page boundaries; after the 90-day outbox purge a fresh page still shows "Delivery unconfirmed" and offers no Retry.
- **Done when:** tests green.
- [ ] Merged

#### PR-49 · PRJ-08 · Concurrency and invariants suite

- **Task:** [PRJ-08](05-implementation-tasks.md#prj-08--concurrency-and-invariants-suite-m) · size M · milestone M2 · receive-only slice: yes (see §5 note)
- **Branch:** `feat/inbox-prj-08-concurrency-suite` (PROPOSED) · **Depends on:** PR-44, PR-45 · **Touches:** `apps/api` tests
- **Does:**
  - Adds dedicated tests for the lock-before-`nextval` rule: two concurrent writers, and a reader that never sees a higher `seq` without the lower one in the same conversation.
  - Adds invariants U1 and U2, idempotent replay, and the "no hint before commit" hook point.
- **Not in this PR:** new writer behaviour.
- **Blocked by / needs:** PR-44, PR-45.
- **Tests:** breaking the lock order makes a named test fail. This is the proof the suite works.
- **Done when:** the suite passes, and the deliberate lock-order break fails it.
- [ ] Merged

### M3 — Read-only inbox and WhatsApp inbound

#### PR-50 · API-01 · Inbox module skeleton, port, DI and feature flag

- **Task:** [API-01](05-implementation-tasks.md#api-01--inbox-module-skeleton-port-di-feature-flag-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-api-01-skeleton` (PROPOSED) · **Depends on:** PR-49 (05 appendix), PR-18 (FND-06), PR-30 (FND-15, recommended) · **Touches:** `apps/api/src/modules/inbox/`, `apps/api/src/app.ts`
- **Does:**
  - Creates the `modules/inbox/` layout from `01` §3.2. Adds the port `provider/inboxProvider.ts` and the normalised `providerEvents.ts`. The full list of port methods is set in this PR; `05` gives only examples.
  - Adds a fake provider for tests, wires the module into `app.ts`, and adds the `INBOX_ENABLED_WORKSPACES` gate.
- **Not in this PR:** a Meta implementation (PR-51 onward).
- **Blocked by / needs:** nothing beyond the dependencies above.
- **Tests:** the module compiles with the fake provider; the architecture lint passes.
- **Done when:** compile and architecture lint pass.
- [ ] Merged

#### PR-51 · META-01 · Graph client, typed errors and budgets

- **Task:** [META-01](05-implementation-tasks.md#meta-01--graph-client-typed-errors-budgets-m) · size M · milestone M3 · receive-only slice: yes (chain only)
- **Branch:** `feat/inbox-meta-01-graph-client` (PROPOSED) · **Depends on:** PR-50, PR-07 (SP-02 pins the version and the error codes) · **Touches:** `apps/api/src/modules/integrations/metaNative/`
- **Does:**
  - One `META_GRAPH_API_VERSION` constant for every call, and a bearer header.
  - Typed errors `{ httpStatus, code, subcode, type, safeMessage }`, mapped to the codes in `01` §5.3. Per-call timeouts. Retries only for idempotent GETs, with backoff; never for sends, uploads or the code exchange.
  - Redis budgets per workspace and channel that fail closed (`service_unavailable`). Logs the endpoint name only.
- **Not in this PR:** any business call to Meta.
- **Blocked by / needs:** PR-07 (G14, G22, G27). Q-DB-18 (budget values) and Q-META-4 (budget store). Defaults: Redis, fail closed.
- **Tests:** error mapping table; no retry on POST; budget store down means refusal; token never in logs or URLs.
- **Done when:** tests green.
- [ ] Merged

#### PR-52 · META-02 · Webhook verifier, receiver and receipts

- **Task:** [META-02](05-implementation-tasks.md#meta-02--webhook-verifier-receiver-receipts-m--needs-sp-09-sp-01-live-confirmation-is-deferred-q-2-build-against-the-documented-signature-scheme-and-fixtures-re-verify-when-a-url-exists) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-meta-02-webhook-receiver` (PROPOSED) · **Depends on:** PR-51, PR-06 (SP-09), PR-40 (receipts) · **Touches:** `apps/api/src/webhooks/`, `apps/api/src/modules/integrations/metaNative/`, tests
- **Does:**
  - The GET handshake uses a constant-time compare and the `hub.mode` rule (default `subscribe`, confirmed by SP-01).
  - The POST receiver for `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram` runs: body cap; HMAC over the raw bytes, failing closed with no unsigned path; parse; route by `phone_number_id` or Instagram account ID. An unknown channel returns 200, writes nothing, and records a metric.
  - Writes one redacted receipt per change, with its idempotency key, then returns a fast 200. Rejection reasons follow `01` §5.6.
- **Not in this PR:** the drain (PR-54) or any message write.
- **Blocked by / needs:** SP-01 for live confirmation (Q-2, rule 11). Q-META-1 (signing secret: default `META_APP_SECRET`). Q-META-2 (response codes: default 200 for an unknown identity, 503 for a persistence failure).
- **Tests:** valid, invalid and missing signature; one-byte tamper; oversize body; unknown channel writes nothing; duplicate delivery creates one receipt; a log scan finds no canaries.
- **Done when:** tests green; live check marked pending Q-2.
- [ ] Merged

#### PR-53 · META-03 · WhatsApp parser, inbound mapper and identity

- **Task:** [META-03](05-implementation-tasks.md#meta-03--whatsapp-parser-inbound-mapper-identity-l) · size L · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-meta-03-whatsapp-inbound` (PROPOSED) · **Depends on:** PR-52 · **Touches:** `apps/api/src/modules/integrations/metaNative/whatsapp/`, fixtures, tests
- **Does:**
  - `whatsappWebhookParser` validates every entry, change, message and status with Zod.
  - `whatsappInboundMapper` follows the type table in `03` §B2. Unknown types become an `unsupported` placeholder. Reactions are ignored. The mapper never throws.
  - `whatsappIdentity` uses `wa_id` as primary, handles BSUID aliases, and never merges identities by name. It outputs normalised events for PRJ-03.
- **Not in this PR:** the database write (PR-44 does it).
- **Blocked by / needs:** SP-01 is deferred (Q-2), so the first fixtures are synthetic (rule 11). G6 (BSUID rollout) is still open until SP-02 (D-38 notes the status).
- **Tests:** one fixture per message type; alias matching; unknown type placeholder; multi-element batches.
- **Done when:** tests green.
- [ ] Merged

#### PR-54 · META-04 · webhookDrain loop

- **Task:** [META-04](05-implementation-tasks.md#meta-04--webhookdrain-loop-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-meta-04-drain` (PROPOSED) · **Depends on:** PR-53, PR-44 (PRJ-03), PR-40 · **Touches:** `apps/api/src/modules/inbox/loops/`, tests
- **Does:**
  - Claims receipts with `SKIP LOCKED` and a lease. Retries are bounded with backoff. After the limit a receipt is marked `dead` and a metric is recorded.
  - Status receipts for unknown message IDs are held, not dropped. The loop is idempotent by design, runs behind `INBOX_LOOPS_ENABLED`, and shuts down gracefully.
- **Not in this PR:** outbound sends.
- **Blocked by / needs:** Q-4 (loops run inside the API process by default; the topology is still open, D-12).
- **Tests:** two drainers never process the same receipt; a poison receipt goes `dead`; a held status resolves when its message arrives.
- **Done when:** tests green.
- [ ] Merged

#### PR-55 · Dev seed for the receive-only slice (PROPOSED, optional)

- **Task:** none in 05 (PROPOSED; see §5) · size PROPOSED S/M · milestone M3 · receive-only slice: optional
- **Branch:** `feat/inbox-dev-seed-whatsapp` (PROPOSED) · **Depends on:** PR-19 (workspace), PR-11 (secret box), PR-40 (tables), PR-52 (receiver) · **Touches:** a dev-only script in `apps/api`, a new `package.json` script name, tests
- **Does:**
  - A developer-only script creates a workspace member, a WhatsApp channel row (a test phone-number ID as the provider identity), and an encrypted credential row through the secret box.
  - A helper sends a signed, synthetic WhatsApp payload to the local receiver, using `META_APP_SECRET`. The whole receive path runs without Meta and without Q-2.
- **Not in this PR:** any production use, any real token, any Meta call. The guard that refuses to run in production or against a non-local database is PROPOSED.
- **Blocked by / needs:** D-19 (whether a dev-only script may live in the repository). A new `package.json` script name is needed.
- **Tests:** the script refuses production and non-local targets; seeded rows pass the same constraints as production; a signed payload is accepted once, and a replay creates no second receipt.
- **Done when:** a developer can see a seeded conversation in the list.
- [ ] Merged or dropped

#### PR-56 · META-05 · WhatsApp status ingestion

- **Task:** [META-05](05-implementation-tasks.md#meta-05--whatsapp-status-ingestion-s) · size S · milestone M3 · receive-only slice: yes (chain only; see §5)
- **Branch:** `feat/inbox-meta-05-status` (PROPOSED) · **Depends on:** PR-42 (status rank), PR-38, PR-54 · **Touches:** `apps/api/src/modules/integrations/metaNative/whatsapp/`, tests
- **Does:**
  - `whatsappStatusMapper` applies a status through `statusRank` inside the `UPDATE … WHERE` clause.
  - Maps the error code and title to a safe code of 64 characters or fewer.
- **Not in this PR:** outbound sends (PR-70).
- **Blocked by / needs:** SP-02 for the status enum and error codes (G14, G17).
- **Tests:** catalogue cases 19–25.
- **Done when:** tests green.
- [ ] Merged

#### PR-57 · SP-01 · Webhook and signature capture (deferred)

- **Task:** [SP-01](05-implementation-tasks.md#sp-01--webhook-and-signature-capture-m--needs-t-004-dev-app-and-a-public-https-url-for-the-api-q-2-none-for-now-so-this-spike-is-deferred-rule-11) · size M · milestone M3 (deferred) · receive-only slice: no
- **Branch:** `docs/inbox-sp-01-webhook-capture` (PROPOSED) · **Depends on:** PR-04 (dev app), Q-2 (public HTTPS URL) · **Touches:** `apps/api/__tests__/fixtures/meta/`, `docs/unified-inbox/03-meta-integration.md` §G
- **Does:**
  - Captures real WhatsApp and Instagram payloads: the signature header and scheme, batching, retry behaviour on non-200, maximum payload size, the Instagram read and postback field, and the GET `hub.mode`.
  - Method: a throwaway receiver that logs headers and a salted hash of the body, never content, then a forced 500.
  - Commits sanitised fixtures and records the answers in `03` §G. Closes Q-META-1 and Q-META-2.
- **Not in this PR:** product code. The code does not wait for this spike (rule 11).
- **Blocked by / needs:** Q-2 (D-03). Until then the synthetic fixtures from PR-52 and PR-53 stay in use.
- **Tests:** the captured fixtures replace the synthetic ones; the SP-09 signature test runs again with the captured vector.
- **Done when:** fixtures committed; `03` §G updated.
- [ ] Merged

#### PR-58 · API-02 · Conversations list, counts and detail

- **Task:** [API-02](05-implementation-tasks.md#api-02--conversations-list-counts-detail-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-api-02-list` (PROPOSED) · **Depends on:** PR-47 (PRJ-06), PR-50 (API-01) · **Touches:** `apps/api/src/modules/inbox/routes`, `packages/contracts`, tests
- **Does:**
  - `GET …/conversations` takes `tab`, `q`, `channelId`, `from`, `to`, `cursor` and `limit`. Unknown filters return 422.
  - `GET …/counts` returns `all`, `unread`, `needsAction` and `resolved`, capped at 100.
  - `GET …/conversations/:conversationId` returns the read cursor, forced unread, the Needs Action reason, and window info with the effective `expiresAt`. Cursors are opaque base64url.
- **Not in this PR:** commands (PR-59).
- **Blocked by / needs:** nothing beyond the dependencies.
- **Tests:** authorisation (401, 403, and 404 across tenants); filters; keyset paging; no content or PII in logs.
- **Done when:** tests green.
- [ ] Merged

#### PR-59 · API-03 · Timeline and conversation commands

- **Task:** [API-03](05-implementation-tasks.md#api-03--timeline-and-conversation-commands-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-api-03-timeline-commands` (PROPOSED) · **Depends on:** PR-46 (PRJ-05), PR-48 (PRJ-07), PR-50 · **Touches:** `apps/api/src/modules/inbox/routes`, tests
- **Does:**
  - `GET …/timeline` returns messages and events, newest first, keyset on `seq`.
  - `POST …/read`, `…/unread` and `…/status`, and `PUT …/needs-action`.
  - Adds the realtime hook point as a no-op interface.
- **Not in this PR:** sends (PR-67).
- **Blocked by / needs:** Q-11 (only `open` and `resolved` are in the P0 UI).
- **Tests:** authorisation; cross-tenant 404; `needs-action` returns 422 when the conversation is resolved; a read with a `throughMessageId` from another conversation returns `message_not_found`.
- **Done when:** tests green.
- [ ] Merged

#### PR-60 · API-05 · Channels routes

- **Task:** [API-05](05-implementation-tasks.md#api-05--channels-routes-s) · size S · milestone M3 · receive-only slice: no
- **Branch:** `feat/inbox-api-05-channels` (PROPOSED) · **Depends on:** PR-35 (DB-01), PR-18, PR-14 · **Touches:** `apps/api/src/modules/inbox/routes`, tests
- **Does:**
  - Lists channels, never with tokens. Disconnect deletes the credentials, keeps the channel row, and writes an `audit_events` row. Health is read from the stored state.
  - Permissions: `channels.manage` for disconnect; `inbox.read` for reads. Disconnect and health need no plan check.
- **Not in this PR:** connect (PR-74, PR-82).
- **Blocked by / needs:** Q-43 (who holds `channels.manage`).
- **Tests:** the list has no token fields; disconnect deletes credentials and writes one audit row; a member without `channels.manage` gets 403.
- **Done when:** tests green.
- [ ] Merged

#### PR-61 · API-07 · Quick replies and templates read

- **Task:** [API-07](05-implementation-tasks.md#api-07--quick-replies-and-templates-read-s) · size S · milestone M3 · receive-only slice: no
- **Branch:** `feat/inbox-api-07-quick-replies-templates` (PROPOSED) · **Depends on:** PR-39 (DB-04), PR-35 (templates), PR-16 (ENT-02) · **Touches:** `apps/api/src/modules/inbox/routes`, tests
- **Does:**
  - CRUD for quick replies: members read; `quickReplies.manage` writes. `quickReplies.max` is checked on create.
  - `GET templates` returns APPROVED templates only, filterable by language.
- **Not in this PR:** sending a template (PR-72).
- **Blocked by / needs:** Q-25 (all members see all conversations; quick-reply writes need `quickReplies.manage`).
- **Tests:** a moderator can create a quick reply, and an agent cannot (`08` §2 case 2); non-APPROVED templates are not returned; the limit returns 403 `plan_limit_reached`.
- **Done when:** tests green.
- [ ] Merged

#### PR-62 · UI-01 · @repo/inbox scaffold, keys and API hooks

- **Task:** [UI-01](05-implementation-tasks.md#ui-01--repoinbox-scaffold-keys-api-hooks-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-ui-01-package` (PROPOSED) · **Depends on:** PR-22 (FND-08), PR-10 (FND-16), PR-29 (FND-13), PR-27 (FND-14) · **Touches:** `packages/inbox/`, `apps/expo/src/app/(workspace)/inbox/` (thin route adapters)
- **Does:**
  - Creates the package with the repository generator (`pnpm generate`), then moves its tests into `__tests__/`.
  - Adds the `inboxKeys` factory (`[module, resource, workspaceId, …params]`), `inboxApi`, error mapping, the hooks of `04` §5.2 against the contracts, and a fake ApiClient for tests.
- **Not in this PR:** screens (PR-63 onward).
- **Blocked by / needs:** D-29 for any styled component. `@repo/inbox` may import only `@repo/ui`, `@repo/theme`, `@repo/contracts`, `@repo/api-client` and `@repo/utils` (`01` §3.2).
- **Tests:** key[2] is the workspace for every key (TA-10); error to UI class mapping.
- **Done when:** tests green; the package builds through `pnpm build:packages`.
- [ ] Merged

#### PR-63 · UI-02 · Conversation list screen

- **Task:** [UI-02](05-implementation-tasks.md#ui-02--conversation-list-screen-l) · size L · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-ui-02-list` (PROPOSED) · **Depends on:** PR-62, PR-58 (API-02), PR-24, PR-25, PR-26 · **Touches:** `packages/inbox/src/screens/`, route adapter, tests
- **Does:**
  - Four tabs (All, Unread, Needs Action, Resolved) with server counts; search with a 300 ms debounce and 3–100 characters; a filter sheet (channel, dates).
  - Rows: avatar initials, channel glyph, bold when unread, time in the workspace timezone, preview, and a "99+" badge. Infinite keyset pages. Skeleton, empty, no-results and error states.
- **Not in this PR:** the thread (PR-64).
- **Blocked by / needs:** Q-FE-10 (one empty line for all tabs: "No conversations here."). Q-FE-1 (breakpoints).
- **Tests:** TA-02 to TA-04.
- **Done when:** tests green; web export passes.
- [ ] Merged

#### PR-64 · UI-03 · Thread: messages, bubbles and timeline cards

- **Task:** [UI-03](05-implementation-tasks.md#ui-03--thread-messages-bubbles-timeline-cards-l) · size L · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-ui-03-thread` (PROPOSED) · **Depends on:** PR-62, PR-59 (API-03), PR-24, PR-26 · **Touches:** `packages/inbox/src/screens/`, `components/`, tests
- **Does:**
  - An inverted list, with 60-second grouping, date separators in the workspace timezone, and an unread divider.
  - Bubbles for text, media (signed URL), template, placeholder and private note. A staff-only Order Draft event card (`01` §5.5 `TimelineEventType`).
  - Ticks by channel policy: Instagram shows one tick (Q-DB-10). A "new messages" pill. Mark-read triggers `open` and `arrival`.
- **Not in this PR:** the composer (PR-76).
- **Blocked by / needs:** nothing new; the Instagram send question (D-22) changes the composer, not this screen.
- **Tests:** TA-05, TA-06, TA-13.
- **Done when:** tests green.
- [ ] Merged

#### PR-65 · UI-06 · Responsive modes and mobile navigation

- **Task:** [UI-06](05-implementation-tasks.md#ui-06--responsive-modes-and-mobile-navigation-m) · size M · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-ui-06-responsive` (PROPOSED) · **Depends on:** PR-28 (SP-08 results), PR-29, PR-26, PR-64 · **Touches:** `packages/inbox/src/layout/`, route layout, tests
- **Does:**
  - Modes `pending`, `stack`, `split` and `splitDocked` come from theme breakpoints (md at 768, xl at 1280).
  - List plus slot layout. A mobile stack with the floating bottom nav and a full-screen profile. No navigator is mounted while the breakpoint is unknown, so the static export stays safe.
- **Not in this PR:** the customer panel (PR-77).
- **Blocked by / needs:** Q-FE-1 (thresholds), Q-FE-2 (iPad lock), Q-FE-3 (sidebar behind a toggle).
- **Tests:** TA-01 and TA-11; the SP-08 results are cited.
- **Done when:** tests green; `pnpm export:web` passes.
- [ ] Merged

#### PR-66 · UI-10 · Refetch policy and realtime seam

- **Task:** [UI-10](05-implementation-tasks.md#ui-10--refetch-policy-and-realtime-seam-s) · size S · milestone M3 · receive-only slice: yes
- **Branch:** `feat/inbox-ui-10-refetch` (PROPOSED) · **Depends on:** PR-63, PR-64, PR-27 · **Touches:** `packages/inbox/src/hooks/`, tests
- **Does:**
  - Refetches page 1 of the list, the open thread, counts and channels on focus, reconnect and online.
  - Polls every 20 seconds while the screen is active and visible.
  - Defines `InboxRealtimeSource` with a no-op default, so REL-04 can plug in later without changing screens.
- **Not in this PR:** push or SSE.
- **Blocked by / needs:** Q-20 (live push after launch; default yes). Placed in M3 by this file, not by 05 (D-23).
- **Tests:** TA-14 (polling and focus parts).
- **Done when:** tests green.
- [ ] Merged

### M4 — Send and connect

#### PR-67 · API-04 · Send and retry routes

- **Task:** [API-04](05-implementation-tasks.md#api-04--send-and-retry-routes-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-api-04-send` (PROPOSED) · **Depends on:** PR-45 (PRJ-04), PR-50 (API-01) · **Touches:** `apps/api/src/modules/inbox/routes`, tests
- **Does:**
  - `POST …/messages` (text, media IDs, template, `isPrivate`) and `POST …/messages/:messageId/retry`, backed by PRJ-04 with the fake provider.
  - A replay with the same `clientMessageId` returns 200 with the original result. A different request hash returns 409 `idempotency_conflict`. A new provider send returns 202 once the message and outbox rows exist. A private note never reaches a provider.
- **Not in this PR:** the Graph call (PR-70) and the composer (PR-76).
- **Blocked by / needs:** Q-15 (retry is explicit only). D-22 (Instagram sends). The send rate limits from FND-02 names; a `rate_limited` response comes before any outbox row.
- **Tests:** idempotency (replay 200, conflict 409); gates (`window_expired` 409, `channel_disconnected` 409, `template_not_approved` 422); private notes never reach the provider; cross-tenant 404; rate limit checked before any outbox row.
- **Done when:** tests green.
- [ ] Merged

#### PR-68 · API-06 · Customers slice routes

- **Task:** [API-06](05-implementation-tasks.md#api-06--customers-slice-routes-l) · size L · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-api-06-customers` (PROPOSED) · **Depends on:** PR-37 (DB-02), PR-50 (API-01), PR-14 (FND-19) · **Touches:** `apps/api/src/modules/customers/`, inbox routes, tests
- **Does:**
  - Customer for a conversation: get, create or link. Linking is explicit only; phone-match suggestions never link automatically.
  - `PATCH` and `DELETE` a customer (erasure steps per `02`), tags, notes, and a summary.
  - The summary's orders, total spent and "customer since" come from a provider interface that returns empty until the orders module exists. `CustomerSummary` has no balance field.
- **Not in this PR:** the orders module (not planned in any doc; Q-23).
- **Blocked by / needs:** Q-23 (no orders module yet). Q-DB-14 (email is not unique). Q-21 (account deletion and workspace deletion rules).
- **Tests:** catalogue cases 64–70; no balance field in any response; erasure keeps the conversation.
- **Done when:** tests green.
- [ ] Merged

#### PR-69 · API-08 · Attachments: uploads, signed URLs and storage adapter

- **Task:** [API-08](05-implementation-tasks.md#api-08--attachments-uploads-signed-urls-storage-adapter-m--first-ask-the-user-about-bucket-privacy-and-cors-q-31-then-add-the-storage_-names-to-the-env-schema-the-user-supplies-the-values) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-api-08-attachments` (PROPOSED) · **Depends on:** PR-40 (upload table), PR-09 (env names), PR-50 · **Touches:** `apps/api/src/modules/inbox/attachments/`, storage adapter, tests
- **Does:**
  - An `AttachmentStorage` interface (create upload URL, head, bounded server-side read and write for checks, get download URL, delete, build key) with one S3-compatible adapter. The adapter needs a dependency check first.
  - `POST …/attachments/uploads` reserves a slot atomically (32 outstanding per workspace), presigns a PUT with `Content-Type` and an exact `Content-Length`, then checks size and type and promotes the bytes to a server-only key.
  - `GET …/attachments/:id/url` returns a short-lived signed URL after a membership check, never stored or logged. `POST …/copy` retries a copy.
- **Not in this PR:** direct upload from a client until the adapter and client pass the contract test for that combination.
- **Blocked by / needs:** Q-31 (bucket privacy and CORS: ask the user first, then the user supplies `STORAGE_*` values; D-05). D-26 (names). Q-3 (S3-compatible; Cloudflare R2 today). Q-14 (no malware scanner in P0). The contract tests need a real R2 or MinIO bucket, which CI does not have.
- **Tests:** unit with an in-memory fake: reservation limits; cross-workspace 404; SVG bytes with an allowed type rejected; size mismatch rejected at head; a replayed PUT cannot change validated bytes; expired and rejected uploads cleaned up; no URL in logs. Adapter contract tests on real R2 and MinIO: an exact-size body succeeds; missing, altered, short and oversized bodies are rejected and leave no object behind.
- **Done when:** unit tests green; contract tests recorded as pending until a real bucket exists.
- [ ] Merged

#### PR-70 · META-06 · WhatsApp send and outboxSender

- **Task:** [META-06](05-implementation-tasks.md#meta-06--whatsapp-send-and-outboxsender-l) · size L · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-meta-06-whatsapp-send` (PROPOSED) · **Depends on:** PR-56 (META-05), PR-67 (API-04), PR-51 (META-01), PR-40 · **Touches:** `apps/api/src/modules/integrations/metaNative/whatsapp/`, loops, tests
- **Does:**
  - `whatsappSendMessage` sends text with reply context. Interactive messages are out of P0 (`03` H25); the spec wording is unclear (D-31).
  - The `outboxSender` loop claims pending rows, marks them `sending`, calls Graph, stores the provider ID, and sets `sent`. A 4xx sets `failed` with a safe code. A timeout or 5xx leaves the row `sending` until its lease expires, then `abandoned`, and it is never recreated.
  - An explicit retry reuses the message row. The W5 recipient hold is enforced at acceptance, at retry and at queued dispatch.
- **Not in this PR:** Instagram (PR-84).
- **Blocked by / needs:** SP-02 (G14, G15: error codes and idempotency). Q-15 and Q-META-5: no automatic resend; explicit retry with a duplicate warning.
- **Tests:** catalogue cases 30–36; a contact with an unresolved identity change returns 422 `validation_failed` at send and at retry, with no outbox work or Meta call; a hold raised after enqueue stops dispatch before any provider call; no second call on replay; an ambiguous send is never resent automatically; a status webhook for an `abandoned` ID changes it to `sent`.
- **Done when:** tests green on mocks; live send pending Q-2.
- [ ] Merged

#### PR-71 · META-07 · Media in and out

- **Task:** [META-07](05-implementation-tasks.md#meta-07--media-in-and-out-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-meta-07-media` (PROPOSED) · **Depends on:** PR-69 (API-08), PR-52, PR-70 · **Touches:** `apps/api/src/modules/integrations/metaNative/`, tests
- **Does:**
  - `attachmentCopier` copies inbound media into storage. It uses a host allowlist, refuses private addresses, re-validates redirects, enforces a byte cap while streaming, sniffs the MIME type, and moves `copy_status` through its states with retry and backoff.
  - `whatsappMediaUpload` uploads, then sends by media ID. An upload failure fails the send. There is no link fallback.
- **Not in this PR:** a malware scanner (Q-META-8: none in P0).
- **Blocked by / needs:** SP-02 for media limits (G23). Q-META-8 (downloads are forced as attachments).
- **Tests:** oversize, wrong type, expired URL leads to `expired`, and a failure keeps the message.
- **Done when:** tests green.
- [ ] Merged

#### PR-72 · META-08 · Templates sync and send

- **Task:** [META-08](05-implementation-tasks.md#meta-08--templates-sync-and-send-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-meta-08-templates` (PROPOSED) · **Depends on:** PR-51, PR-35 (DB-01), PR-61 (API-07) · **Touches:** `apps/api/src/modules/integrations/metaNative/whatsapp/`, loops, tests
- **Does:**
  - The `templateSync` loop reads pages. It is complete-or-fail: a failed run keeps the old list, and absent rows are deleted only after a full success. Only APPROVED templates are sendable. Staleness is 3 hours and up to 25 channels per run (`03` H35).
  - The template send path matches name and language exactly, and checks parameters (`template_params_invalid`).
- **Not in this PR:** the picker UI (PR-80).
- **Blocked by / needs:** SP-02 (G17: template model and paging). Q-10 (a template send counts as an answer; default yes).
- **Tests:** a partial page failure changes nothing; an unapproved template returns `template_not_approved`.
- **Done when:** tests green.
- [ ] Merged

#### PR-73 · SP-04 · Embedded Signup on web and native (spike, deferred)

- **Task:** [SP-04](05-implementation-tasks.md#sp-04--embedded-signup-on-web-and-native-m--deferred-until-a-public-https-url-exists-q-2) · size M · milestone M4 (deferred) · receive-only slice: no
- **Branch:** `docs/inbox-sp-04-embedded-signup` (PROPOSED) · **Depends on:** Q-2 (public HTTPS setup page), PP-5 (Embedded Signup configured), PR-04 · **Touches:** `docs/unified-inbox/04-frontend.md` §5.9
- **Does:**
  - Tests the Embedded Signup popup in the system browser on iOS, Android and desktop web. Records the exact `FB.login` options, whether `redirect_uri` is needed on code exchange, and the `WA_EMBEDDED_SIGNUP` event shape and order.
  - Verifies the DEC-G return link carries only `attemptId` and `workspaceId`, with no code, token or ticket. Records the cancelled and failed outcomes.
- **Not in this PR:** product code.
- **Blocked by / needs:** Q-2 (D-03), PP-5 (T-004). Q-FE-14 (D-10) closes only when TA-16, M-09 and the manual web pass all pass (`04` §12).
- **Tests:** manual on web, iOS and Android, with the results written into `04` §5.9.
- **Done when:** on web, iOS and Android a real signup reaches `completed`; a dismissed dialog and a Meta error each end in the state `04` §5.9 defines.
- [ ] Merged

#### PR-74 · META-09 · WhatsApp connect (Embedded Signup)

- **Task:** [META-09](05-implementation-tasks.md#meta-09--whatsapp-connect-embedded-signup-l--needs-sp-04-pp-5) · size L · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-meta-09-whatsapp-connect` (PROPOSED) · **Depends on:** PR-73 (SP-04), PR-16 (ENT-02), PR-52, PR-35, PR-11 (secret box) · **Touches:** `apps/api/src/modules/inbox/routes`, `apps/api/src/modules/integrations/metaNative/whatsapp/`, `apps/expo/src/app/connect/whatsapp.tsx`
- **Does:**
  - `POST …/channels/whatsapp/connect` returns a single-use ticket used as `state`. It lasts 60 minutes (Q-48) and only its hash is stored.
  - `POST …/channels/whatsapp/complete` checks the ticket, consumes it in one conditional update, exchanges the code once (never retried), discovers the number, subscribes the app to the WABA and reads the subscription back, encrypts and stores the token, runs a health check, creates the channel row, and starts a template sync.
  - The page `connect/whatsapp.tsx` checks the origin on a dot boundary and keeps the ticket in the URL fragment.
  - Entitlements: `complete` calls `assertEntitled(channel.whatsapp)` and `assertWithinLimit(channels.max)` in the transaction that creates or reactivates the channel. A refresh never counts.
- **Not in this PR:** Instagram (PR-82). WhatsApp history sync (IMP-03, PR-95).
- **Pilot guard (D-20):** until PR-95 merges, the connect start and `complete` refuse any request that asks for history sync with 422 `validation_failed`, server-side. The UI does not offer it. Pilot workspaces onboarded before PR-95 get no history import.
- **Blocked by / needs:** the Q-45 gate: decide whether WhatsApp history is offered, and record it in 06, before this is built (D-20). SP-04 and PP-5 (Q-2). D-30: the status on creation (`connecting` or `connected`).
- **Tests:** a replayed ticket returns 409; a cross-workspace ticket returns 409; a ticket used after 60 minutes returns 409; the origin check rejects `evilfacebook.com`; no secrets in logs or URLs.
- **Done when:** the flow is tested with mocks; live checks are marked pending Q-2 and PP-5.
- [ ] Merged

#### PR-75 · META-10 · channelHealth loop

- **Task:** [META-10](05-implementation-tasks.md#meta-10--channelhealth-loop-s) · size S · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-meta-10-health` (PROPOSED) · **Depends on:** PR-74 (META-09), PR-51 · **Touches:** `apps/api/src/modules/inbox/loops/`, tests
- **Does:**
  - Reads quality and status for each channel on a jittered cadence within the budgets. The default is every 30 minutes (Q-META-10).
  - Maps Meta authorisation errors to `reauthorization_required`. Stores a safe `status_reason` on the channel row (`03` H34).
- **Not in this PR:** the health screen (PR-78).
- **Blocked by / needs:** SP-02 (G18: health read path and enums).
- **Tests:** an auth error flips the status; failures are visible state, not silent.
- **Done when:** tests green.
- [ ] Merged

#### PR-76 · UI-04 · Composer, send lifecycle and drafts

- **Task:** [UI-04](05-implementation-tasks.md#ui-04--composer-send-lifecycle-drafts-l) · size L · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-ui-04-composer` (PROPOSED) · **Depends on:** PR-67 (API-04), PR-64 (UI-03), PR-24 (FND-10), D-09 · **Touches:** `packages/inbox/src/composer/`, `send/`, `drafts/`, tests
- **Does:**
  - Composer modes for Reply and Private note; an attach menu; a quick-reply trigger; send button states.
  - Pending, failed and "Delivery unconfirmed" handling as in `04` §5.4. An in-flight store keyed by workspace and conversation (FE-D9). Draft persistence through an adapter, cleared on logout and on workspace switch. Restore rules.
- **Not in this PR:** the attach tray and picker (PR-80).
- **Blocked by / needs:** D-09 (Q-FE-11: the composer clears on tap; sign-off needed before composer work). Q-FE-6 (draft persistence and privacy sign-off before release). Q-16 and Q-FE-4 (emoji: OS keyboard only; needs sign-off). AsyncStorage is not installed (`04` §0), so a dependency check comes first.
- **Tests:** TA-07.
- **Done when:** tests green; sign-offs recorded.
- [ ] Merged

#### PR-77 · UI-05 · Customer panel and divider handle

- **Task:** [UI-05](05-implementation-tasks.md#ui-05--customer-panel-and-divider-handle-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-ui-05-customer-panel` (PROPOSED) · **Depends on:** PR-68 (API-06), PR-64 (UI-03), PR-26 (FND-12), PR-23 (FND-09) · **Touches:** `packages/inbox/src/customer/`, tests
- **Does:**
  - Panel sections: contact rows with copy, stats, tags with add and remove, recent orders, and notes.
  - An unlinked state ("Add customer details"). `DividerHandle` open and closed behaviour exactly as `AGENTS.md` §7. The open or closed preference is persisted.
- **Not in this PR:** an order module or Create Order.
- **Blocked by / needs:** Q-23 (hide Create Order and recent orders until orders exist; stats show "No orders yet"). D-08 (pane widths 330 and 390).
- **Tests:** TA-01 and TA-09 (sections and zero states, no balance field, tag rollback, notes wait for the server, copy is announced).
- **Done when:** tests green.
- [ ] Merged

#### PR-78 · UI-07 · States and banners

- **Task:** [UI-07](05-implementation-tasks.md#ui-07--states-and-banners-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-ui-07-states` (PROPOSED) · **Depends on:** PR-76 (UI-04), PR-60 (API-05), PR-75 (META-10) · **Touches:** `packages/inbox/src/states/`, tests
- **Does:**
  - Window banner and expired composer: WhatsApp shows a template action; Instagram shows an explanation.
  - Channel disconnected and reauthorisation banner with Reconnect, shown only to members with `channels.manage`. Offline banner. Permission and error states.
- **Not in this PR:** new routes.
- **Blocked by / needs:** nothing new beyond the dependencies.
- **Tests:** TA-08 and TA-12.
- **Done when:** tests green.
- [ ] Merged

#### PR-79 · UI-08 · Channel connect screens

- **Task:** [UI-08](05-implementation-tasks.md#ui-08--channel-connect-screens-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-ui-08-connect-screens` (PROPOSED) · **Depends on:** PR-74 (WhatsApp part); PR-82 (Instagram part) · **Touches:** `apps/expo/src/app/connect/`, `packages/inbox/src/connect/`, tests
- **Does:**
  - Empty-inbox calls to action, by role.
  - The WhatsApp signup screen, wired to META-09.
  - Instagram connect through the SellerDesk HTTPS setup page in the system browser. The return link carries `attemptId` and `workspaceId` (`04` §5.9). Setup and health states.
- **Not in this PR:** the Instagram half can ship only after PR-82. 05 places UI-08 in M4, so this file proposes splitting it (D-23 notes the milestone gaps).
- **Blocked by / needs:** D-10 (Q-FE-14: native connect return). The `GET …/setup` route is named in `01` §5.2 but no task defines it (D-38 covers naming hazards).
- **Tests:** role-based rendering; ticket handling.
- **Done when:** tests green; the native return is tested on web, iOS and Android (D-10).
- [ ] Merged

#### PR-80 · UI-09 · Attachments, templates and quick replies UI

- **Task:** [UI-09](05-implementation-tasks.md#ui-09--attachments-templates-quick-replies-ui-m) · size M · milestone M4 · receive-only slice: no
- **Branch:** `feat/inbox-ui-09-attachments-templates` (PROPOSED) · **Depends on:** PR-69 (API-08), PR-72 (META-08), PR-61 (API-07) · **Touches:** `packages/inbox/src/attachments/`, `templates/`, `quickReplies/`, tests
- **Does:**
  - Attachment tray with uploading, failed, too large and unsupported states.
  - Template picker (APPROVED only) with a parameter form in React Hook Form and Zod.
  - Quick-reply sheet.
- **Not in this PR:** server rules (already in the API).
- **Blocked by / needs:** D-36: `react-hook-form` is a direct dependency of `packages/auth` only. `apps/expo` cannot import it under pnpm's strict mode (`04` §0), so `@repo/inbox` needs its own dependency after a check. Q-FE-5 (undefined variables: confirm before insert; default).
- **Tests:** per-state rendering; parameter validation.
- **Done when:** tests green.
- [ ] Merged

### M5 — Instagram and hardening

#### PR-81 · SP-03 · Instagram OAuth, token, send and media URL (spike, deferred)

- **Task:** [SP-03](05-implementation-tasks.md#sp-03--instagram-oauth-token-send-media-url-m--deferred-until-a-public-https-callback-url-exists-q-2) · size M · milestone M5 (deferred) · receive-only slice: no
- **Branch:** `docs/inbox-sp-03-instagram-spike` (PROPOSED) · **Depends on:** PR-04 (dev app), Q-2 (public HTTPS callback URL) · **Touches:** `docs/unified-inbox/03-meta-integration.md` §G; sanitised fixtures under `apps/api/__tests__/fixtures/meta/` only if needed
- **Does:**
  - Closes G8 to G10, G12, G26, G28 and G30 in `03`: token lifetime and refresh endpoints, header auth, profile fields and permissions, the meaning of read events, and whether Meta can fetch outbound media from a short-lived signed URL (Q-META-3).
  - Records each answer with its evidence in `03` §G.
- **Not in this PR:** product code (rule 11).
- **Blocked by / needs:** Q-2 (D-03). The Q-META-3 answer decides whether Instagram outbound attachments are enabled or disabled in P0 (see D-22).
- **Tests:** none automated. Each answer cites its evidence (development-mode test accounts or a sanitised fixture).
- **Done when:** the `03` §G answers are recorded; Instagram outbound attachments are either enabled by evidence or disabled for P0 (per `05`).
- [ ] Merged

#### PR-82 · META-11 · Instagram connect (OAuth)

- **Task:** [META-11](05-implementation-tasks.md#meta-11--instagram-connect-oauth-m--needs-sp-03-pp-3) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-meta-11-instagram-connect` (PROPOSED) · **Depends on:** PR-81 (SP-03), PR-16 (ENT-02), PR-11 (FND-04), PR-35 (DB-01), PR-51 (META-01), PR-60 (API-05) · **Touches:** `apps/api/src/modules/inbox/routes`, `apps/api/src/modules/integrations/metaNative/instagram/`, tests
- **Does:**
  - `POST …/channels/instagram/connect` creates a server-stored, single-use `state` that lasts 60 minutes (Q-48). Only its hash is stored.
  - `GET /integrations/meta/instagram/callback` checks the `state`, exchanges the code, gets the long-lived token, reads the account ID and handle, encrypts the token and its expiry, creates or updates the channel, subscribes the fields, and redirects to the app.
  - A reconnect must match the existing account ID. Failure responses are generic. A per-IP rate limit applies. The code never appears in a persistent URL or log.
  - The callback calls `assertEntitled(channel.instagram)` and `assertWithinLimit(channels.max)` in the channel-creating transaction. An expired `state` fails before either check.
- **Not in this PR:** inbound (PR-83) and send (PR-84).
- **Blocked by / needs:** SP-03 (G8 to G10). PP-3 (App Review for users outside app roles; needed for live use only). Q-2 for a public callback URL (live checks only). D-32: add a read-back check after the subscribe call (`03` C1).
- **Tests:** a replayed `state` and a `state` older than 60 minutes are each refused before any Meta call; failure responses are generic; no secret or code in logs or URLs; a cross-workspace attempt is refused.
- **Done when:** tests green on mocks; live checks pending Q-2 and PP-3.
- [ ] Merged

#### PR-83 · META-12 · Instagram inbound and profileFetch

- **Task:** [META-12](05-implementation-tasks.md#meta-12--instagram-inbound-and-profilefetch-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-meta-12-instagram-inbound` (PROPOSED) · **Depends on:** PR-82 (META-11), PR-52 (META-02), PR-54 (META-04), PR-81 (SP-03) · **Touches:** `apps/api/src/modules/integrations/metaNative/instagram/`, loops, tests
- **Does:**
  - `instagramWebhookParser` and `instagramInboundMapper` handle messages, echoes, postbacks and unsend (which sets `is_deleted`). Read events follow the SP-03 result.
  - Routing uses `entry.id`. Identity is the pair (channel, IGSID). Contacts are never merged by name.
  - A `profileFetch` loop runs asynchronously and fails soft. It stores a placeholder name and retries later.
- **Not in this PR:** history import (PR-94).
- **Blocked by / needs:** SP-03 (read events and postbacks; G12 and G26). Q-2 for live webhooks.
- **Tests:** a profile failure still stores the message; an unknown account writes nothing; echo handling as the fixtures define it (`03` §C); unsend sets `is_deleted`.
- **Done when:** fixture tests green; live check pending Q-2.
- [ ] Merged

#### PR-84 · META-13 · Instagram send

- **Task:** [META-13](05-implementation-tasks.md#meta-13--instagram-send-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-meta-13-instagram-send` (PROPOSED) · **Depends on:** PR-70 (META-06), PR-67 (API-04), PR-82 (META-11), PR-69 (API-08, only if media is enabled) · **Touches:** `apps/api/src/modules/integrations/metaNative/instagram/`, loops, tests
- **Does:**
  - `instagramSendMessage` sends text. Media is sent only if SP-03 shows that Meta can fetch the signed URL (Q-META-3). Uses header auth.
  - The server window gate runs before any Graph call.
  - Multipart progress is persisted and the retry block in `02` §2.7 applies. Definitive failures carry a safe code. Ambiguous attempts become `abandoned` and are never resent automatically.
- **Not in this PR:** Messenger send (PR-97).
- **Blocked by / needs:** D-22 (the Instagram P0 send rule: the sources conflict, so decide before this PR). SP-03 (media; Q-META-3). PR-82 (channel row).
- **Tests:** an expired window returns 409 before any call; a partial attachment failure surfaces and blocks whole-message retry; a timeout or crash after dispatch cannot make the message retryable.
- **Done when:** tests green on mocks; live send pending Q-2 and PP-3.
- [ ] Merged

#### PR-85 · META-14 · instagramTokenRefresh

- **Task:** [META-14](05-implementation-tasks.md#meta-14--instagramtokenrefresh-s) · size S · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-meta-14-token-refresh` (PROPOSED) · **Depends on:** PR-82 (META-11), PR-75 (META-10, for the loop pattern) · **Touches:** `apps/api/src/modules/inbox/loops/`, tests
- **Does:**
  - Refreshes the token on a schedule before expiry, with its own threshold.
  - A failed refresh sets `reauthorization_required` with a reason. A channel never sends with an empty token, and an expired token is never reused silently.
- **Not in this PR:** the reconnect screen (PR-78 covers the banner).
- **Blocked by / needs:** SP-03 (token lifetime and refresh endpoints; G8).
- **Tests:** a refresh success updates the expiry; a failure flips the status; no silent reuse of an expired token.
- **Done when:** tests green.
- [ ] Merged

#### PR-86 · UI-11 · Native E2E (Maestro)

- **Task:** [UI-11](05-implementation-tasks.md#ui-11--native-e2e-maestro-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-ui-11-maestro` (PROPOSED) · **Depends on:** PR-77 (UI-05), PR-78 (UI-07), PR-79 (UI-08), PR-80 (UI-09) · **Touches:** `apps/expo/.maestro/` (replaces the stale `smoke.yml`), a seeded staging API (see D-19)
- **Does:**
  - Replaces `apps/expo/.maestro/smoke.yml`, which asserts "Hello, world".
  - Adds flows M-01 to M-08 from `04` §9, run against a seeded staging API.
- **Not in this PR:** web E2E (Q-FE-9: not part of the P0 gate).
- **Blocked by / needs:** a seeded staging API. No 05 task creates one (PR-55 is a dev seed only; D-19). Maestro is not in any `package.json`, so its install and CI wiring need a decision (D-43).
- **Tests:** the flows themselves, on an iOS build and an Android build.
- **Done when:** flows pass on at least one iOS and one Android build (per `05`).
- [ ] Merged

#### PR-87 · REL-01 · Observability and redaction tests

- **Task:** [REL-01](05-implementation-tasks.md#rel-01--observability-and-redaction-tests-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-rel-01-observability` (PROPOSED) · **Depends on:** PR-70 (META-06), PR-71 (META-07), PR-72 (META-08), PR-75 (META-10): the M4 code whose logs and metrics it checks · **Touches:** the logging and metrics modules (location to confirm), `apps/api/__tests__/`
- **Does:**
  - Implements the metrics and log allowlist from `01` §5.8.
  - Adds a log scanner test with synthetic canaries (phone, email, token, signature, raw payload). The test fails if any canary reaches a log line.
  - Proposes alert thresholds in the PR: webhook lag, dead receipts, outbox pending age, channel status, copy failures and Graph budget exhaustion.
- **Not in this PR:** the runbooks (PR-91).
- **Blocked by / needs:** D-44 (the monitoring tool is undecided).
- **Tests:** the log scanner with canaries; the allowlist test.
- **Done when:** tests green; alert thresholds stated in the PR description.
- [ ] Merged

#### PR-88 · REL-02 · Security review pass

- **Task:** [REL-02](05-implementation-tasks.md#rel-02--security-review-pass-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-rel-02-security-review` (PROPOSED) · **Depends on:** PR-87 (REL-01), PR-82 to PR-85 (Instagram), PR-69 (API-08) · **Touches:** `docs/unified-inbox/` (findings), code fixes as found, tests
- **Does:**
  - Walks `03` §F and `01` §6: a tenancy test for every route, webhook negative tests, secret handling, signed URL TTLs, the attachment policy, erasure, single-use OAuth state and ticket, rate limits, and a dependency audit.
  - Records the known fail-open auth limiter with an owner and a follow-up (D-42).
  - Output: each finding is fixed or ticketed.
- **Not in this PR:** new features.
- **Blocked by / needs:** D-42 (the owner of the fail-open auth limiter). Erasure is reviewed again in PR-90.
- **Tests:** a tenancy test per route (built on the DB-07 kit); the webhook negative tests; `pnpm audit:dependencies` (exists in root `package.json`).
- **Done when:** every finding is fixed or ticketed; the accepted risk has an owner and a follow-up in the record.
- [ ] Merged

#### PR-89 · REL-03 · Performance at scale (SP-06)

- **Task:** [REL-03](05-implementation-tasks.md#rel-03--performance-at-scale-sp-06-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-rel-03-performance` (PROPOSED) · **Depends on:** PR-47 (PRJ-06), PR-48 (PRJ-07), PR-49 (PRJ-08), PR-58 (API-02) · **Touches:** a seed script for about 50,000 conversations (location to confirm), `docs/unified-inbox/02` §6, index migrations only with evidence
- **Does:**
  - Seeds 50,000 conversations and large threads in a staging-sized database.
  - Runs `EXPLAIN (ANALYZE, BUFFERS)` on the list, count, unread and search queries.
  - Runs a contention test for the per-conversation lock under bursts.
  - Changes indexes only with evidence, and records the numbers in `02` §6.
- **Not in this PR:** new read features.
- **Blocked by / needs:** D-28 (SP-06 and the DB-03 index list disagree). A staging-sized Postgres, which CI does not have.
- **Tests:** the plans and numbers recorded; the contention test on the real Postgres harness (PR-12).
- **Done when:** numbers recorded in `02` §6; each index change has its plan attached.
- [ ] Merged

#### PR-90 · REL-05 · Retention, erasure and data-deletion callback

- **Task:** [REL-05](05-implementation-tasks.md#rel-05--retention-erasure-data-deletion-callback-m) · size M · milestone M5 · receive-only slice: no
- **Branch:** `feat/inbox-rel-05-retention-erasure` (PROPOSED) · **Depends on:** PR-68 (API-06, erasure steps), PR-40 (DB-05), PR-54 (META-04), PR-82 (META-11) · **Touches:** `apps/api/src/modules/inbox/jobs/` (purge), the Meta callback route under `apps/api/src/modules/integrations/metaNative/`, tests
- **Does:**
  - Scheduled purge jobs use the retention in Q-13 (a proposal: receipts 30 days when processed and 90 when failed; outbox sent 30 and abandoned 90; unconsumed uploads 24 hours; audit 12 months; logs 30 days; messages until erasure).
  - Customer erasure end to end, following the erasure steps in `02` and writing an audit event.
  - A Meta data-deletion callback endpoint (PP-4; Q-META-11). It verifies the signed request, queues erasure and returns the response defined in `03`.
- **Not in this PR:** the privacy page (PP-4 is a legal and hosting task).
- **Blocked by / needs:** Q-13 (confirm the numbers). Q-21 (account and workspace deletion). PP-4 (SellerDesk-hosted deletion instructions and callback URL).
- **Tests:** erasure clears content, mirrors and search text and keeps the conversation; purge bounds (no job deletes a row inside its retention window); the callback rejects an unsigned request.
- **Done when:** tests green; the Q-13 and Q-21 answers recorded in 06 before any purge runs in production.
- [ ] Merged

#### PR-91 · REL-06 · Runbooks and alerts

- **Task:** [REL-06](05-implementation-tasks.md#rel-06--runbooks-and-alerts-s) · size S · milestone M5 · receive-only slice: no
- **Branch:** `docs/inbox-rel-06-runbooks` (PROPOSED) · **Depends on:** PR-87 (REL-01 thresholds), PR-85 (META-14), PR-90 (REL-05) · **Touches:** the repo runbook location (to confirm; `docs/unified-inbox/` is the design folder), alert configuration once D-44 is settled
- **Does:** short runbooks for: webhook feed stalled; token expired or reauthorisation; outbox stuck; Redis or storage down; Meta rate limiting; key rotation; data erasure request; the kill switch (`INBOX_ENABLED_WORKSPACES`).
- **Not in this PR:** alerts beyond the thresholds set in PR-87.
- **Blocked by / needs:** D-44 (the alert tool). The Redis runbook assumes Redis, which is a proposed option only (AGENTS §2).
- **Tests:** none automated. Each runbook is checked against the code path it names.
- **Done when:** runbooks merged and linked from the alert definitions.
- [ ] Merged

### M6 — Pilot

#### PR-92 · REL-07 · Pilot rollout

- **Task:** [REL-07](05-implementation-tasks.md#rel-07--pilot-rollout-m--needs-pp-2pp-3-outcome) · size M · milestone M6 · receive-only slice: no
- **Branch:** `chore/inbox-rel-07-pilot` (PROPOSED) · **Depends on:** PR-86 (UI-11), PR-87 to PR-91 (REL-01, 02, 03, 05, 06), PR-74 (META-09), and PR-82 to PR-85 if the pilot includes Instagram · **Touches:** environment configuration (`INBOX_ENABLED_WORKSPACES`), Meta app settings (manual, outside the repo), docs
- **Does:**
  - Staging soak with Meta test assets.
  - Enables pilot workspaces through `INBOX_ENABLED_WORKSPACES`. Verifies the kill switch and the rollback.
  - Switches the Meta app to live mode only after App Review.
  - Monitors the first week against the alert thresholds.
- **Not in this PR:** new features.
- **Blocked by / needs:** PP-2 and PP-3 outcomes (Business Verification and App Review; their lead times are the largest schedule risk, `03` §A1). Q-2 (public HTTPS URL for the live app). PP-7 (production WABA tier and approved templates, which set the M2 budgets). PP-6 (test assets for the soak).
- **Tests:** the kill switch disables the inbox for a workspace in one step (checked on staging); the rollback path is rehearsed.
- **Done when:** two or more pilot workspaces receive and send live messages; the kill switch is verified; the first week is monitored.
- [ ] Merged

### Post — Post-pilot (not a release gate)

These start only after REL-07 and after each task's gate (`05`). Meta limits here are UNVERIFIED until Q-46 closes.

#### PR-93 · IMP-01 · Imported-message rules and history import schema

- **Task:** [IMP-01](05-implementation-tasks.md#imp-01--imported-message-rules-and-history-import-schema-m--needs-prj-03-db-03) · size M · milestone Post · receive-only slice: no
- **Branch:** `feat/inbox-imp-01-import-rules` (PROPOSED) · **Depends on:** PR-44 (PRJ-03), PR-38 (DB-03), PR-12 (FND-03) for the real-Postgres tests · **Touches:** `packages/database` (the `inbox_history_imports` schema), the `apps/api/src/modules/inbox/` rules, `docs/unified-inbox/01` F7 and `02`
- **Does:**
  - Adds the `imported` marker to inbound writes. Exempts imported rows from the unread, Needs Action, reopen, notification and window-anchor paths (`02` §2.3 to §2.6).
  - Orders imported rows by provider timestamp and dedupes on the inbound key.
  - Creates `inbox_history_imports` (per connection: status, counts, cursor, error) and marks it "planned, post-pilot" in `02`. Makes no provider calls.
- **Not in this PR:** any importer (PR-94, PR-95, PR-97).
- **Blocked by / needs:** decisions to record first, in `01` F7 and `02`: how imported rows sit in the seq-ordered timeline (`02` §2.2, §2.11); whether the window anchor and unread baseline read `last_incoming_at` (`02` §2.4 arm B, §2.6); whether imports change preview and `sort_at` (`02` §2.8). Q-45 (the WhatsApp history gate). REL-07 must be done first.
- **Tests:** the seven cases in `05` IMP-01: no change to unread, Needs Action, status or notifications; the window anchor moves only for the newest customer message by provider time; a duplicate is a no-op; a live receipt that matches an imported row promotes it once (`01` F7); provider-time ordering; an interrupted import resumes with no duplicates; the same final state whether history arrives before or after live messages; imports never use live send or Graph budgets.
- **Done when:** the tests pass on the real Postgres harness (PR-12); the decisions are recorded in `01` F7 and `02`.
- [ ] Merged

#### PR-94 · IMP-02 · Instagram history import job

- **Task:** [IMP-02](05-implementation-tasks.md#imp-02--instagram-history-import-job-m--needs-imp-01-meta-12) · size M · milestone Post · receive-only slice: no
- **Branch:** `feat/inbox-imp-02-instagram-history` (PROPOSED) · **Depends on:** PR-93 (IMP-01), PR-83 (META-12) · **Touches:** `apps/api/src/modules/inbox/jobs/`, `apps/api/src/modules/integrations/metaNative/instagram/`, fixtures under `apps/api/__tests__/fixtures/meta/`
- **Does:**
  - A background job after Instagram connect imports existing DM conversations and the 20 most recent messages per conversation. Requests threads inactive for 30 days are excluded.
  - Bounded batches. Resumable and idempotent through `inbox_history_imports`. Graph calls stay inside the M2 budgets and do not use live-traffic budget (`03` §D6).
  - An auth error (190) stops the job and sets `reauthorization_required` (IG7).
- **Not in this PR:** the import rules themselves (PR-93).
- **Blocked by / needs:** Q-46 (the 20-message and 30-day limits are UNVERIFIED).
- **Tests:** fixture pages only (rule 11); a crash mid-conversation resumes without duplicates; the 30-day exclusion is applied; an auth error stops the job and flips the status; a second full run writes no new rows.
- **Done when:** the fixture import completes twice with identical rows; the limits stay flagged UNVERIFIED until Q-46 closes.
- [ ] Merged

#### PR-95 · IMP-03 · WhatsApp Coexistence: echoes and history sync

- **Task:** [IMP-03](05-implementation-tasks.md#imp-03--whatsapp-coexistence-echoes-and-history-sync-in-onboarding-l--needs-imp-01-meta-09-meta-03--gated-by-q-45) · size L · milestone Post · receive-only slice: no · gated by Q-45
- **Branch:** `feat/inbox-imp-03-coexistence` (PROPOSED) · **Depends on:** PR-93 (IMP-01), PR-74 (META-09), PR-53 (META-03) · **Touches:** `apps/api/src/modules/integrations/metaNative/whatsapp/`, the connect flow (PR-74 route and `apps/expo/src/app/connect/whatsapp.tsx`), a consent step in `packages/inbox`, tests
- **Does:**
  - Subscribes to and processes `smb_message_echoes` (W17) in the same release. An echo counts as a seller reply (`02` §2.5) and is never a customer message.
  - Adds a seller-consent step to the connect flow. Starts the history sync within 24 hours of onboarding. Drops group-chat history. Processes history webhooks under IMP-01.
- **Not in this PR:** enabling Coexistence for any workspace.
- **Lifts the PR-74 pilot guard:** history requests are refused until this PR merges (D-20).
- **Blocked by / needs:** the Q-45 outcome, recorded in 06 before META-09 is built and before this PR merges (D-20). The IMP-01 decisions.
- **Tests:** an echo updates the last human reply and never sets unread or a customer message; a declined consent makes no sync call; group-chat history is dropped; a sync request after the 24-hour start is not attempted. Fixtures only.
- **Done when:** fixture tests pass; the Q-45 outcome is recorded; no workspace is enabled before it.
- [ ] Merged

#### PR-96 · MSG-01 · Messenger channel: connect

- **Task:** [MSG-01](05-implementation-tasks.md#msg-01--messenger-channel-connect-facebook-login-for-business-page-token-subscription-m--needs-meta-01-meta-02) · size M · milestone Post · receive-only slice: no
- **Branch:** `feat/inbox-msg-01-messenger-connect` (PROPOSED) · **Depends on:** PR-51 (META-01), PR-52 (META-02), PR-60 (API-05), PR-11 (FND-04) · **Touches:** `apps/api/src/modules/integrations/metaNative/messenger/`, the channel routes, tests
- **Does:**
  - Connects a Facebook Page through Facebook Login for Business. Stores the Page access token encrypted (FND-04).
  - Subscribes the app to the Page webhook fields and creates the channel row with the existing status enum. Reuses the API-05 channel routes. Uniqueness follows `02` §1.2.
  - Uses the single Graph version and the Bearer header (`03` M1).
- **Not in this PR:** inbound and send (PR-97).
- **Blocked by / needs:** Meta App Review for the Messenger permissions. PP-3 covers only WhatsApp and Instagram, so this needs a decision (D-35). Meta details are UNVERIFIED. Q-2 for live checks.
- **Tests:** a replayed or expired connect attempt is rejected; no token in logs or responses; a Page already bound to another workspace is refused without tenant detail; fixtures and Graph mocks only.
- **Done when:** connect works against mocks; live check pending Q-2 and Meta App Review.
- [ ] Merged

#### PR-97 · MSG-02 · Messenger inbound, send and history import

- **Task:** [MSG-02](05-implementation-tasks.md#msg-02--messenger-inbound-send-and-history-import-l--needs-msg-01-imp-01) · size L · milestone Post · receive-only slice: no
- **Branch:** `feat/inbox-msg-02-messenger-inbound` (PROPOSED) · **Depends on:** PR-96 (MSG-01), PR-93 (IMP-01), PR-67 (API-04) · **Touches:** `apps/api/src/modules/integrations/metaNative/messenger/`, the inbound pipeline (PRJ-03), tests
- **Does:**
  - Maps Page messages into the existing inbound pipeline using the W6 dedupe key.
  - Applies the server window gate on provider time (`02` §2.6). The Messenger window length is UNVERIFIED.
  - Sends text through the Graph client with the Page token.
  - Runs the history import with the IMP-02 job and its 20-message limit (UNVERIFIED). `05` does not list IMP-02 as a dependency of MSG-02 (D-46).
- **Not in this PR:** the connect flow (PR-96).
- **Blocked by / needs:** MSG-01 and IMP-01. The Messenger window and history limits are UNVERIFIED (Q-46). Q-2 for live checks.
- **Tests:** inbound dedupe; a send outside the window is refused before any Graph call; imported history obeys IMP-01; no token in a query string or log.
- **Done when:** fixture tests pass; live checks pending Q-2.
- [ ] Merged

#### PR-98 · REL-04 · Realtime push over SSE (SP-07)

- **Task:** [REL-04](05-implementation-tasks.md#rel-04--realtime-push-over-sse-sp-07-l--phase-2) · size L · milestone Post (05 marks it "Phase 2") · receive-only slice: no
- **Branch:** `feat/inbox-rel-04-sse` (PROPOSED) · **Depends on:** PR-66 (UI-10, realtime seam), PR-92 (REL-07, the post-pilot gate), and the SP-07 spike · **Touches:** `apps/api/src/modules/inbox/stream/`, a Redis pub/sub adapter, `packages/inbox/src/realtime/`
- **Does:**
  - An SSE stream `GET …/stream` authenticated by the Better Auth session, with Redis pub/sub across replicas (`02` §3).
  - A publisher that runs after commit, coalesces events and never fails a write. A membership re-check every 5 minutes. The client `InboxRealtimeSource`.
  - Payloads are hints only. Polling stays as the fallback.
- **Not in this PR:** changes to the polling policy (PR-66).
- **Blocked by / needs:** SP-07 first. It has no heading in `05`; it is defined in `02` §6, `04` §11 and `01` DEC-8. It must show that the native client can carry the `Cookie` on a streaming request and reconnect after AppState changes. Q-20 (live push after launch; default yes). Redis is a proposed option, not a mandatory MVP dependency (AGENTS §2).
- **Tests:** hints-only payloads proven by test; polling still works when the stream drops.
- **Done when:** hints-only payloads proven by test; polling remains as the fallback.
- [ ] Merged

## 5. The receive-only slice

The receive-only slice is the smallest set of PRs that shows an inbound WhatsApp-shaped message in the app: it appears in the list with an unread badge and opens as a thread. It has no send path, no connect flow and no Meta call beyond the webhook. No document defines the receive-only slice: 01 to 08 never use the phrase. Membership is this file's own derivation, the smallest set of PRs needed for an inbound WhatsApp message to appear and open, based on 05's appendix chains (D-46).

Mandatory: **51 PRs**.

| Milestone | PRs                                                        | Tasks                                                                                                  |
| --------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| M0        | PR-03, PR-05, PR-06                                        | T-003, SP-05, SP-09                                                                                    |
| M1        | PR-08 to PR-19 (12)                                        | FND-01, FND-02, FND-16, FND-04, FND-03, FND-05, FND-19, ENT-01, ENT-02, ENT-07, FND-06, FND-07         |
| M1        | PR-22 to PR-29 (8)                                         | FND-08, FND-09, FND-10, FND-11, FND-12, FND-14, SP-08, FND-13                                          |
| M2        | PR-35 to PR-49 (15)                                        | DB-01 to DB-07, PRJ-01 to PRJ-08                                                                       |
| M3        | PR-50, 51, 52, 53, 54, 56, 58, 59, 62, 63, 64, 65, 66 (13) | API-01, META-01, META-02, META-03, META-04, META-05, API-02, API-03, UI-01, UI-02, UI-03, UI-06, UI-10 |

Optional: **PR-55** (proposed dev seed; D-19).

Not in the slice: PR-20, PR-21, PR-30 to PR-34 (ENT-03, ENT-04, FND-15, FND-17, FND-18, ENT-05, ENT-06); PR-60 (API-05) and PR-61 (API-07), which the receive path does not need; PR-57 (SP-01, deferred); and every PR from M4 on.

Caveats:

- PR-45 (outbound write path), PR-49 (invariants suite) and PR-56 (status ingestion) are in the slice only through 05's appendix chains. A stricter reading could drop them (D-46).
- A real WhatsApp message also needs T-004 (PP-1 at least), Q-2 for a public webhook URL, and a channel row. The channel row comes from PR-55 (optional) or PR-74 (META-09, M4, outside the slice).
- Webhook fixtures come from SP-01 (PR-57, deferred). Until it runs, the slice uses fixtures built from the documented scheme in `03`, marked UNVERIFIED (D-55).
- PR-14 (FND-19) is blocked by Q-43 (D-37). FND-19 gates FND-06 and then API-01, so Q-43 is on the slice's critical path.
- ENT-02's default plan depends on open assumptions in `07` (D-27, D-49).

## 6. Parallelism and the corrected critical path

### 6.1 Critical path

This replaces 05's appendix chain where the two differ (D-24).

```text
SP-05 → FND-03 → FND-05 → DB-01 → DB-07 → DB-02 → DB-03 → DB-04 → DB-05 → DB-06
      → PRJ-01 … PRJ-08 → API-01 → META-01 → META-02 → META-03 → META-04 → META-05 → META-06 → UI-04
```

Joins and gates that sit beside the path:

- **FND-19 → ENT-01 → ENT-02 → FND-06** must all land before API-01. The appendix lists FND-06 as a prerequisite of every API route, so this branch is a join, not a side track. Q-43 (D-37) gates FND-19.
- **External gates from day one:** T-004 and PP-1 to PP-8 (`03` §A1). PP-2 and PP-3 have the longest lead times. They gate REL-07, not the code path (D-48).
- **Q-2** (a public HTTPS URL) gates SP-01, SP-03, SP-04 and every live Meta check (D-03). Code does not wait for it.

Changes from 05's appendix: ENT-07 comes before FND-07 (D-25); FND-06 is shown as a join before API-01 (D-24); PRJ-01 and PRJ-02 are pure rules and can start early.

### 6.2 Parallelism map

| Lane                                                                            | Runs alongside                 | Waits for                                         | Notes                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------- |
| Meta program (external)                                                         | everything, from day one       | nothing in the repo                               | T-004, PP-1 to PP-8. Measure PP-2 and PP-3 lead times in week one (D-48). |
| Spikes without a public URL: SP-05 (PR-05), SP-09 (PR-06), SP-02 (PR-07)        | FND-01, FND-02, FND-16, FND-04 | PR-04 (dev app token) for SP-02                   | SP-05 gates FND-03.                                                       |
| Foundation: FND-01, FND-02, FND-16, then FND-04                                 | SP-05; FND-09 to FND-12        | nothing                                           | FND-04 follows FND-02 (D-50).                                             |
| Real Postgres and schema: FND-03, then FND-05                                   | M0 spikes                      | SP-05                                             | FND-05 unblocks ENT-01 and the DB chain.                                  |
| Roles and plans (serial): FND-19, ENT-01, ENT-02, ENT-07, FND-06                | theme and primitives           | Q-43 for FND-19; FND-05 for ENT-01                | FND-06 must land before API-01.                                           |
| Workspaces API and client: FND-07, FND-08, FND-13                               | ENT-03, ENT-04                 | FND-06                                            | FND-13 also needs FND-14.                                                 |
| Plan UI and admin: ENT-03, ENT-04, ENT-05, ENT-06                               | FND-15, FND-17, FND-18         | FND-06 (ENT-03); ENT-02 (ENT-04); FND-13 (ENT-05) | Admin screens need ENT-04.                                                |
| Theme and primitives: FND-09, FND-10, FND-11, FND-12, FND-14, FND-15            | any point; no backend          | FND-09 waits for D-08 and D-29                    | Serial inside FND-10 to FND-12.                                           |
| Data (serial): DB-01, DB-07, DB-02, DB-03, DB-04, DB-05, DB-06                  | nothing                        | FND-05, FND-03                                    | Strictly serial.                                                          |
| Projection rules: PRJ-01, PRJ-02 (pure)                                         | FND-17, FND-18, DB-02 to DB-05 | nothing                                           | Testable without a database.                                              |
| Projection writes (serial): PRJ-03, PRJ-04, PRJ-05, PRJ-06, PRJ-07, PRJ-08      | nothing                        | DB-03                                             | PRJ-03 to PRJ-08 run in order.                                            |
| API core (serial): API-01, META-01, META-02, META-03, META-04, META-05, META-06 | UI-01                          | FND-06 and PRJ-08 for API-01                      | On the critical path.                                                     |
| API routes: API-02, API-03 (M3); API-04 to API-08 (M4)                          | UI screens as they land        | API-01                                            |                                                                           |
| UI scaffold: UI-01                                                              | M2 backend work                | FND-09 to FND-12, FND-14, FND-16                  |                                                                           |
| UI screens: UI-02, UI-03, UI-04, UI-05 to UI-09, UI-10, UI-11                   | API routes as they land        | UI-01, API-02                                     | UI-04 also needs D-09 sign-off.                                           |
| WhatsApp connect and send: META-07, META-08, META-09, META-10                   | UI-04 to UI-08                 | META-06 (send); SP-04 and PP-5 (META-09)          |                                                                           |
| Instagram: SP-03, META-11, META-12, META-13, META-14                            | hardening (M5)                 | SP-03 (deferred, Q-2); PP-3                       | Code can start once META-01 and META-02 exist. Live checks wait for Q-2.  |
| Hardening: REL-01, REL-02, REL-03, REL-05, REL-06                               | the end of M4                  | each task's own dependencies                      | REL-07 comes last.                                                        |

## 7. Pending decisions and risks

Each row is one open item. The "Affects" column lists the PRs that depend on it. Some decision IDs are not used (D-01, D-02, D-04, D-06, D-07, D-11, D-15, D-16, D-45) and are omitted.

| ID   | Item                                                                                                                                                                                   | Affects                      | Needed from                    | Default or status                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| D-03 | Q-2: no public HTTPS URL yet. Blocks SP-01, SP-03, SP-04 and live Meta checks.                                                                                                         | PR-57, PR-73, PR-81          | User (06 Q-2)                  | Deferred. Code does not wait (`05` rule 11).                                                                              |
| D-05 | Q-31: bucket privacy and CORS for attachments. Ask first; the user then supplies `STORAGE_*` values.                                                                                   | PR-69                        | User (06 Q-31)                 | Open.                                                                                                                     |
| D-08 | Q-19 and Q-FE-8: pane widths (list 390, panel 330, thread minimum 480) and token values are provisional.                                                                               | PR-23, PR-77                 | Design sign-off                | Use `04` values until signed off.                                                                                         |
| D-09 | Q-FE-11: the composer clears on tap. Sign-off needed before composer work.                                                                                                             | PR-76                        | User or design                 | Open.                                                                                                                     |
| D-10 | Q-FE-14: native connect return. Closes only when TA-16, M-09 and the manual web pass all pass (`04` §12).                                                                              | PR-73, PR-74, PR-79          | User                           | Open.                                                                                                                     |
| D-12 | Q-4: where the loops run. Default is inside the API process.                                                                                                                           | PR-54, PR-70                 | Architecture                   | Default: API process. Open.                                                                                               |
| D-13 | SP-08 (layout spike) has no task in 05. Added here as PR-28.                                                                                                                           | PR-28, PR-65                 | File owner                     | Recorded as a gap.                                                                                                        |
| D-14 | ENT-01 assumes `workspaces` has no rows when its migration runs (no backfill).                                                                                                         | PR-15                        | Migration owner                | Assumed. Confirm before any shared database.                                                                              |
| D-17 | Two role enums: `WorkspaceRole` (`01` §5.5) and `MemberRole` (`08`).                                                                                                                   | PR-10, PR-14                 | Architecture                   | Choose one in `@repo/contracts` (FND-16). Open.                                                                           |
| D-18 | `03` H11 says the release rule for a disconnected identity belongs to `02`. `02` has no such rule.                                                                                     | PR-35                        | Architecture                   | Default: refuse an identity bound to another workspace with no tenant detail. Release undefined.                          |
| D-19 | Seed data: PR-55 (dev seed, optional), and a staging seed for UI-11 and REL-03. No 05 task owns either.                                                                                | PR-55, PR-86, PR-89          | Architecture                   | PR-55 is a proposal. Open.                                                                                                |
| D-20 | Q-45: is WhatsApp history offered? Record the answer in 06 before META-09 is built.                                                                                                    | PR-74, PR-93, PR-95          | User (06 Q-45)                 | Default: no history import, refused server-side until PR-95 (`05` META-09 guard). No workspace enabled before the answer. |
| D-21 | Changesets and CHANGELOG policy for product PRs.                                                                                                                                       | §2 rule 6                    | Maintainers                    | None required today.                                                                                                      |
| D-22 | Instagram P0 send: `02` §2.6 and Q-DB-9 keep the block until SP-03; `03` C6 and H28 allow text. Q-9 (attachments) follows SP-03.                                                       | PR-67, PR-83, PR-84          | User (06 Q-9)                  | Open. Decide before PR-84.                                                                                                |
| D-23 | 05's milestone rows omit UI-10 and UI-11. Its M5 row lists REL-*, including REL-04, which 05 marks Phase 2. SP-01, SP-03 and SP-04 are placed by when they unblock.                    | §3, PR-66, PR-86, PR-98      | File owner                     | Placed in M3, M5 and Post here.                                                                                           |
| D-24 | 05's appendix critical path omits FND-06 as a join to API-01. FND-06 is treated here as the middleware task only.                                                                      | §6, PR-18                    | File owner                     | Corrected in §6.                                                                                                          |
| D-25 | ENT-07 placed before FND-07, because FND-07 needs a default plan at runtime.                                                                                                           | PR-17                        | File owner                     | Proposed.                                                                                                                 |
| D-26 | `STORAGE_*` env names differ between `01` §5.7 and the names in FND-02 and API-08.                                                                                                     | PR-09, PR-69                 | Architecture                   | Confirm one set before FND-02 lands. Open.                                                                                |
| D-27 | Default plan versus trial: `07` A8, and the `ensureBillingAccount` wording in 05.                                                                                                      | PR-16, PR-19                 | User (`07` A8)                 | Open.                                                                                                                     |
| D-28 | SP-06 and the DB-03 index list disagree on which indexes exist up front.                                                                                                               | PR-38, PR-89                 | Architecture (`02` §6)         | Indexes change only with evidence from PR-89.                                                                             |
| D-29 | Styling: Unistyles (`04` §0, 05 T-001) versus NativeWind (`04` FE-D4, 05 FND-10 to FND-12). HEAD lists both.                                                                           | PR-01, PR-23, PR-24          | User (T-001, Q-7)              | Open. Leave styling as is until T-001 decides.                                                                            |
| D-30 | META-09: does the channel row start as `connecting` or `connected`?                                                                                                                    | PR-74                        | Architecture (`02`, `04` §5.9) | Open.                                                                                                                     |
| D-31 | META-06 says interactive messages are "per P0", but `03` H25 excludes them.                                                                                                            | PR-70                        | `03` owner                     | Default: out of P0 (`03` H25).                                                                                            |
| D-32 | `03` C1: the Instagram subscribe call has no read-back check.                                                                                                                          | PR-82                        | `03` owner                     | Add a read-back to META-11's spec.                                                                                        |
| D-33 | No suspension error code. `04` has none; `07` A6 and §11 list the gap.                                                                                                                 | PR-16, PR-21                 | `07` owner                     | Open.                                                                                                                     |
| D-34 | `orders.max` and `products.max` have no enforcing task.                                                                                                                                | PR-16, PR-21                 | `07` owner                     | Open. Add a task or remove the limit.                                                                                     |
| D-35 | Messenger App Review is not in PP-3, which covers WhatsApp and Instagram only.                                                                                                         | PR-96                        | `03` §A1 owner                 | Add a Messenger review step before MSG-01 goes live.                                                                      |
| D-36 | `react-hook-form` is a direct dependency of `packages/auth` only. `apps/expo` cannot import it under pnpm strict mode.                                                                 | PR-80                        | Architecture                   | Check, then add the dependency to `packages/inbox`.                                                                       |
| D-37 | Q-43 (moderator permissions): `08` says Q-43 confirms the default; 06 lists Q-43 as open.                                                                                              | PR-14                        | User (06 Q-43)                 | Treat as open until 06 says closed. Blocks FND-19 and therefore API-01.                                                   |
| D-38 | ID collisions: `03`'s M1 to M3 are Meta rules, not milestones; DB-1 to DB-13 (`02` §0) and DB-01 to DB-07 (tasks); EN-n (`07`) and ENT-n (tasks); M-nn flows (`04` §9) and milestones. | All                          | File owner                     | Always write the full ID with its document.                                                                               |
| D-39 | AGENTS.md names Chatwoot as the inbox engine (§2, §7). The inbox docs say Meta is called directly.                                                                                     | PR-01                        | User (T-001)                   | Until T-001 lands, the inbox docs win for inbox behaviour (§8).                                                           |
| D-40 | `07` is untracked in git. Rule 1 of §2 merges the auth branch first.                                                                                                                   | §2, PR-15                    | User                           | Confirm the branch and commit `07` before PR-01.                                                                          |
| D-41 | Retention periods are proposals (Q-13, Q-DB-13, Q-META-9). No owner is named.                                                                                                          | PR-40, PR-90                 | User (product and legal)       | Confirm before REL-05 purge jobs run.                                                                                     |
| D-42 | Q-29: the auth rate limiter fails open when Redis is down. No owner recorded.                                                                                                          | PR-88                        | User (06 Q-29)                 | Record an owner and a follow-up before REL-02 closes.                                                                     |
| D-43 | Maestro is not in any `package.json`. Its install and CI wiring are not decided.                                                                                                       | PR-86                        | File owner                     | Add the wiring in UI-11, or run the flows by hand.                                                                        |
| D-44 | Monitoring tool not chosen (AGENTS §11 lists it as undecided).                                                                                                                         | PR-87, PR-91, PR-92          | Architecture                   | Choose before REL-01.                                                                                                     |
| D-46 | Appendix read literally gives the 51-PR slice (§5). The appendix does not list IMP-02 as a dependency of MSG-02, although MSG-02 uses the IMP-02 job.                                  | §5, PR-97                    | File owner                     | Confirm the slice and MSG-02's dependencies.                                                                              |
| D-47 | Q-22 and Q-DB-19: ask for the workspace timezone at creation, or default it?                                                                                                           | PR-19                        | User (06 Q-22)                 | Default: `Asia/Kolkata`. Open.                                                                                            |
| D-48 | PP-2 and PP-3 lead times are not measured, and 06 does not record them.                                                                                                                | PR-04, PR-92                 | User                           | Measure in week one (`03` §A1).                                                                                           |
| D-49 | `07` has 19 open assumptions (A1 to A21; A5 confirmed, A11 resolved).                                                                                                                  | PR-15 to PR-21, PR-33, PR-34 | User (`07` §11)                | Each needs an answer before its PR.                                                                                       |
| D-50 | 05 states FND-03 before FND-05 and FND-02 before FND-04 (execution order and appendix). Documented, not inferred.                                                                      | PR-11, PR-12, PR-13          | User                           | Confirm that 05 is intended.                                                                                              |
| D-51 | `04` R8 is wrong: `expo-clipboard` and `react-native-svg` are direct `apps/expo` dependencies (verified).                                                                              | none (doc fix)               | File owner                     | Fix `04` R8 in a docs PR.                                                                                                 |
| D-52 | Q-46: Meta history limits (20 messages, 30 days, Messenger window) are UNVERIFIED.                                                                                                     | PR-94, PR-97                 | Meta documentation             | Flagged UNVERIFIED until closed.                                                                                          |
| D-53 | Q-35b: plan numbers are dummy dev values in `plansCatalogue.ts` (`07` §4a).                                                                                                            | PR-17                        | User (06 Q-35b)                | Dev values until confirmed. Production `--apply` is blocked until then.                                                   |
| D-55 | Webhook fixtures and the signature scheme are unverified until SP-01 runs (PR-57 deferred).                                                                                            | PR-52, PR-57                 | `03` §G                        | Build against the documented scheme; re-verify when a URL exists.                                                         |
| D-56 | SP-05: CI has no Postgres service yet, and the database role answer is not recorded.                                                                                                   | PR-05, PR-12                 | Architecture (`02` §0)         | Record the answer before FND-03.                                                                                          |

## 8. Scope notes

- **P0 channels are Instagram and WhatsApp** (`AGENTS.md` §6). Messenger (MSG-01, MSG-02) is post-pilot. Its connect needs an App Review that is not yet in PP-3 (D-35).
- **History import is post-pilot** (IMP-01 to IMP-03). WhatsApp history waits on Q-45 (D-20). IMP-03 (Coexistence) is not enabled for any workspace until Q-45 is recorded.
- **Live push (REL-04) is post-pilot** (Q-20, default yes). P0 uses refetch on focus and about 20-second polling (UI-10).
- **Realtime and Redis are proposals**, not MVP requirements (`AGENTS.md` §2).
- **No orders module is planned in these docs** (Q-23). Create Order, recent orders and order totals stay hidden until one exists (PR-68, PR-77). There is no customer outstanding balance (`AGENTS.md` §6).
- **No web E2E in P0** (Q-FE-9). Maestro only (D-43 covers how it is wired).
- **Chatwoot wording:** `01` and `03` say Meta is called directly. `AGENTS.md` §2 and §7 describe Chatwoot as the inbox engine. T-001 (PR-01) changes the `AGENTS.md` wording.
- **Precedence until T-001 lands, in plain words:** for inbox behaviour, the inbox docs' decisions win. For general conventions that `AGENTS.md` states correctly (naming, tests, package scripts, security), `AGENTS.md` wins. `04` §0 ranks `AGENTS.md` below its own decisions, so that conflict stays open (D-39).
- **Scope of this file:** it orders the work and tracks status. It does not change task specs (`05`) or product decisions (`06`). Where this file disagrees with 05, the PR block says so and §7 records it.

## 9. Changelog and status

Last updated 2026-12-04.

How to use this file:

- Tick `- [ ] Merged` in a PR block only after that PR is merged to `main`. Leave it unticked while the PR is open.
- 05 owns each task's spec. This file owns the order, the PR split and status. If 05 changes, update the PR block here and add a changelog line.
- Every change to order, PR split or a D-decision's status gets a dated changelog line.
- The status boxes reflect the date above. This file did not check which tasks already have partial code on the current branch (`feat/auth-figma-flows`).

Changelog:

- **2026-12-04:** First version. 98 PR blocks: the 96 task IDs in 05, plus SP-08 (a spike with no task in 05) and PR-55 (a proposed dev seed). Milestones M0 to M6 and Post. Open decisions are in §7.
