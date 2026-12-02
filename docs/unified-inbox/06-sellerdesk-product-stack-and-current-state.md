# 06. SellerDesk product, technology stack and current state

> Status: ANALYSIS — SellerDesk @ 8114aea; nothing executed

**Scope.** Repository `/Users/p0m072g/Documents/sellerdesk`, branch `refactor/rename-mobile-app-to-expo`, HEAD `8114aea` (2026-12-02). The working tree is clean apart from the untracked `docs/unified-inbox/` folder. This document records what the product is meant to do (AGENTS.md), what the repository contains, and where the two differ. It takes no decisions. Decisions live in `10-architecture-decisions.md` and are cited by ID only in §9.

**Evidence tags.**

| Tag | Meaning |
|---|---|
| [V] | Read or searched in this pass. Cited as `path:line`. |
| [I] | Inference from verified facts. |
| [NR] | Not run. No install, test, lint, typecheck, build or registry lookup was performed. |

Items taken only from research notes 07 and 08 and not re-read are grouped in §4.8 as "per notes 07/08, not re-read".

## Table of contents

1. [Summary](#1-summary)
2. [Product definition](#2-product-definition)
3. [Technology choices: target versus actual](#3-technology-choices-target-versus-actual)
4. [Repository inventory](#4-repository-inventory)
5. [Gap analysis](#5-gap-analysis)
6. [Contradictions between AGENTS.md and the repository](#6-contradictions-between-agentsmd-and-the-repository)
7. [Open questions](#7-open-questions)
8. [Reuse assessment](#8-reuse-assessment)
9. [Implications for SellerDesk](#9-implications-for-sellerdesk)
- [Appendix A. Evidence index](#appendix-a-evidence-index)
- [Appendix B. Method and limits](#appendix-b-method-and-limits)

## 1. Summary

- **Product.** SellerDesk is a multi-tenant business-operations workspace for small Instagram and WhatsApp sellers in India. Its core journey is Conversation → Customer → Order → Invoice → Payment → Fulfilment, and it is explicitly "not merely a chat client or an ERP" (AGENTS.md:5). [V]
- **Repository state.** The repo is the `expo-turbo-starter` 1.0.2 template with a SellerDesk overlay (`.template-initialized.json:2-9`, `CHANGELOG.md:7`). The only product-like screen is a user-creation demo at route `/auth`. [V]
- **Absent foundations.** No Chatwoot code, configuration or documentation; no Supabase client or project; no workspace, membership or role model; no authentication; no realtime; no inbox, conversation, customer or order code. [V] (absence sweep, §4.7)
- **Backend.** One table (`users`), one migration, three routes. `GET /auth` returns up to 20 users' names and emails to any caller and `POST /auth` is open (`authRoutes.ts:12`, `:52`). No auth middleware exists. [V]
- **Lockfile drift.** 12 specifier mismatches between manifests and `pnpm-lock.yaml` across 4 of the 8 importers that declare dependencies (§3.3). Six CI job invocations run `pnpm install --frozen-lockfile`, so a clean CI run would most likely fail. The mismatch is [V]; the failure is [I][NR].
- **Drift origin.** The React mismatch (manifest 19.2.3, lock 19.3.1) is created by the merge `8114aea`. The Expo and Router patch mismatches come from `bdf00a6`, which changed manifests without regenerating the lock (§3.4). [V]
- **Styling.** Unistyles 3.3.0 is installed, not NativeWind or React Native Reusables. AGENTS.md §2 lists those as "proposed; respect actual repo choices". [V]
- **Design tokens.** The theme has no lavender or purple token; the primary is indigo `#4F46E5` (`packages/theme/src/colors.ts:8`). Light focus (2.98:1 on white) and input borders (1.31:1) fall below the 3:1 non-text reference. [V] (computed in §5.5)
- **Tooling conflicts.** The package generator writes `src/index.test.ts` (`scripts/generate.mjs:228`), which AGENTS.md §3 forbids. README and `docs/working-with-agents.md:81` describe colocated tests. [V]
- **Reusable base.** The module factory pattern, Hono RPC typing, Zod validator, error envelope, database client factory, query provider, theme tokens and boundary lint are usable with the caveats in §8. [V]

## 2. Product definition

### 2.1 What SellerDesk is

AGENTS.md §1 defines SellerDesk as a multi-tenant SaaS workspace for small social-commerce businesses, initially Instagram and WhatsApp sellers in India (AGENTS.md:5). It states that the mockups are visual references, not executable specifications, and that not every visible button is a confirmed capability (AGENTS.md:15). Explicit newer user decisions override older PRD and mockup details (AGENTS.md:7). [V]

The source documents are the MVP PRD v1.0 (external, not in this repo) and an external UI/UX specification (AGENTS.md:9-12). Neither was available to this analysis. [V]

### 2.2 Core journey and current state

| Stage | What AGENTS.md requires | Repository state |
|---|---|---|
| Conversation | Instagram and WhatsApp threads, handled through Chatwoot as inbox engine (AGENTS.md:193) | No Chatwoot integration, no tables, no UI. [V] |
| Customer | Seller-owned profile; channel identities matched only on reliable identifiers, never by display name (AGENTS.md:125-126) | No customers table. The `users` table is an auth demo. [V] |
| Order | Created from Inbox, Orders or Customer details; statuses New to Returned; server-computed totals in integer minor units (AGENTS.md:127, 197-202) | No order tables, money helpers or order routes. [V] |
| Invoice | Unique numbers, PDF, private storage, channel-compatible share (AGENTS.md:129, 211) | No invoice code. No `supabase/` storage config. [V] |
| Payment | Manual UPI, cash, bank transfer, custom; Unpaid, Partially Paid, Paid, Refunded; no gateway (AGENTS.md:212-213) | None. [V] |
| Fulfilment | Order status transitions and stock effects at confirmation and cancellation (AGENTS.md:128, 202, 206) | No inventory or fulfilment code. [V] |

### 2.3 Scope tiers (AGENTS.md §6)

| Tier | Contents (from AGENTS.md) | Notes |
|---|---|---|
| P0 launch | Workspace and auth setup; Instagram and WhatsApp connectivity; unified inbox and conversation management; customers and tags; catalog, variants and stock; orders; invoices and PDF; manual full and partial payments; business settings including INR and basic GST configuration (AGENTS.md:149) | Billing here means seller-to-customer billing, distinct from SellerDesk subscription billing (AGENTS.md:149). |
| P1 | Basic automations and reminders; team assignment and private notes per PRD prioritisation; advanced inbox filters; low-stock alerts; dashboards and reports; UPI links; further segmentation (AGENTS.md:151) | Some P1 interactions appear in mockups and may be built early, "do not interpret mockups as a change to launch priority" (AGENTS.md:151). |
| P2 / out of scope | Advanced AI and chatbots; visual automation builder; mass campaigns; marketplace sync; full accounting or GST filing; warehouse or multi-location inventory; advanced shipping and accounting integrations (AGENTS.md:153) | Razorpay is future work. Customer-level outstanding balance is explicitly excluded; order- and invoice-level balances are kept (AGENTS.md:153). |


### 2.4 Unified Inbox requirements (AGENTS.md §6, §7, §9)

| Area | Requirement | Reference |
|---|---|---|
| Desktop layout | Left app navigation, conversation list, central chat, right customer panel. Preserve the "white/lavender-purple" design language. | AGENTS.md:171 |
| Main filters | Exactly four: **All, Unread, Needs Action, Resolved**. No Open, Pending, Mine or Snoozed as main tabs. Channel, assignee or team, labels, priority and dates may be secondary filters. | AGENTS.md:172 |
| Filter semantics | Unread is independent of conversation status. Needs Action is a SellerDesk-defined flag or view whose mapping to Chatwoot status or labels must be designed and tested. Whether All includes resolved and snoozed must be defined before release. | AGENTS.md:172 |
| Conversation list | Search; channel badge; customer name and avatar; last message; time; unread count. Preserve filters and selection. States: no selection, empty, no results. | AGENTS.md:173 |
| Right panel (desktop) | Divider-handle design. Open: full customer panel with one right-facing collapse chevron on the divider. Closed: panel hidden, chat expands, one left-facing reopen chevron on the right edge. No collapsed icon rail, no duplicate icons. Accessible names, focus and keyboard interaction. | AGENTS.md:174 |
| Mobile | Approved rounded navigation and lavender background. Tap the customer header or details control to open a full-screen profile or sheet. Chat is focused with no permanent columns. | AGENTS.md:175 |
| Mobile navigation | Rounded floating bottom navigation: Inbox, Orders, Products, Customers, More. More exposes Overview, Invoices and Payments, Automations, Reports and Analytics, Settings, support, as implemented. | AGENTS.md:163 |
| Conversation actions | Resolve or reopen; mark unread; flag Needs Action; assign or unassign; team; add or remove tags; internal notes; priority; snooze where applicable. Mute, block and bulk actions are proposed and need confirmation of support and semantics. | AGENTS.md:179 |
| Action hygiene | Conversation status and customer tags are distinct. Avoid duplicate unexplained icons. A More menu contains only usable actions. | AGENTS.md:180 |
| Customer panel | Name and avatar; channel or username; phone; email; address when known; customer-since date; total orders; total spent; tags; recent orders (number, status, date, amount); notes with timestamps; assignment; link to full profile. Edit, tag, view all orders, manage notes where authorised. Hide missing optional fields or show a not-provided state. No outstanding-balance metric. | AGENTS.md:181 |
| Notes | Customer notes belong to the customer profile. Conversation private notes belong to a thread and are never sent to the customer. The distinction must be visible. | AGENTS.md:182 |
| Composer | Reply composer; private or internal note mode; canned replies; approved WhatsApp templates; emoji; attachments. Product sharing and Create Order are commerce actions. | AGENTS.md:186 |
| Planned composer features | Search within chat; reply to a message; message context menu; image preview and download; file preview and removal; voice recording, preview, cancel and send; failed-send retry. Only supported channel features may be exposed. No fake presence, calling or read receipts. Delivery state only from reliable provider data. | AGENTS.md:187 |
| Messaging window | Meta messaging-window and template rules enforced server-side. Expired-window state shows an approved-template action when available. Approved templates are distinct from plain canned replies. No promise of native product cards or PDFs on every channel. | AGENTS.md:188 |
| Required UI states | Loading skeleton; empty inbox; no results; disconnected Instagram or WhatsApp with reconnect; network error and retry; permission error; attachment or upload failure; template or send failure. Preserve drafts on recoverable errors. | AGENTS.md:189 |
| Chatwoot boundary | Chatwoot is the inbox engine for conversations, messages and supported contact, label, assignment, private-note, canned-response and lifecycle functions. SellerDesk owns commerce records and UI. Use a provider adapter. Decide the source of truth per entity. Avoid two writable copies. Verify the installed Chatwoot version, edition, permissions and channel capabilities before building actions. Do not assume its database schema. | AGENTS.md:191-193 |
| Feature parity | Equivalent supported capabilities on web and native, not identical layouts. | AGENTS.md:163, 222 |

### 2.5 Commerce touchpoints inside the inbox (AGENTS.md §8)

Only the parts of §8 that the inbox touches are listed.

| Touchpoint | Requirement | Reference |
|---|---|---|
| Create Order entry points | Inbox, Orders and Customer details use the same shared workflow. Prefill the customer and link the originating conversation where available. Manual creation without a conversation must be supported. | AGENTS.md:199 |
| Create Order layout | Preferred direction, pending visual approval: large centred desktop modal, full-screen mobile equivalent, three vertically stacked collapsible sections expanded by default. The older horizontal design is superseded. | AGENTS.md:200 |
| Create Order sections | Customer Details; Products and Items; Payment and Order Summary. Product selection is a step in the same modal, not a nested modal. Sticky header and footer. Cancel; Save as Draft where draft support exists; Review Order; Confirm. Preserve or confirm before discarding drafts. Show success with a link to the order or invoice from chat. No automatic confirmation message unless configured. | AGENTS.md:201 |
| Order statuses | New, Confirmed, Processing, Shipped, Delivered, Cancelled, Returned. Transitions and inventory consequences to be defined before implementation. Payment status is separate. | AGENTS.md:202 |
| Product sharing from chat | Search, select product or variant, preview and remove before send. Sharing does not create an order or reserve stock. | AGENTS.md:207 |
| Invoice from chat | Generated from orders; preview; PDF download; channel-compatible share; invoice history. | AGENTS.md:211 |
| Customer panel stats | Total orders and total spent; recent orders; no customer-level outstanding balance. | AGENTS.md:181, 212 |

### 2.6 Terminology gap: "order draft card"

AGENTS.md does not define an "order draft card". The nearest references are the Save as Draft action and draft preservation (AGENTS.md:201), the "Preserve unsaved drafts" rule (AGENTS.md:221), and the statement that order and payment events appear as timeline cards (`10-architecture-decisions.md` §D4, `conversation_timeline_events`). This is an open terminology question, and this document does not define the term. [V]

## 3. Technology choices: target versus actual

### 3.1 Layer table (AGENTS.md §2 against HEAD)

| Layer | AGENTS.md direction | Actual at HEAD | Status | Evidence |
|---|---|---|---|---|
| Frontend | One Expo / RN / RN Web app for web, Android and iOS; Expo Router | One Expo app `apps/expo`; `react-native-web` ~0.21.4; Expo Router Stack only | Aligned in shape | `apps/expo/package.json:29-40`; `apps/expo/src/app/_layout.tsx:22-31` |
| Language | TypeScript strict | TypeScript ~6.0.3 at root. `apps/expo/tsconfig.json` extends `expo/tsconfig.base` and not the root base; sets `strict: true` | Partial | `package.json` (devDependencies); `apps/expo/tsconfig.json` |
| Monorepo | Turborepo, workspace packages | Turborepo (`turbo.json`); pnpm workspaces `apps/*`, `packages/*` | Aligned | `turbo.json`; `pnpm-workspace.yaml` |
| Backend | Hono on Bun | Hono 4.13.23. `dev` and `start` run `bun`. Tests run `jest` with ts-jest on Node. CI does not install Bun. | Partial. Bun exists only in scripts. | `apps/api/package.json:9-10`; `.github/workflows/ci.yml` |
| Database | Supabase-hosted PostgreSQL | `DATABASE_URL` with `postgres` 4.2.0 (postgres.js) and Drizzle. No Supabase project, no `supabase/` directory. | Partial. Postgres-compatible; Supabase not wired. | `packages/database/src/client.ts:7`; `apps/api/src/env.ts:4`; repo root listing |
| ORM and migrations | Drizzle ORM and Drizzle Kit | drizzle-orm 0.45.4; drizzle-kit 0.31.11; one migration | Aligned (one table) | `packages/database/package.json:19-24`; `packages/database/drizzle/0000_yummy_sabra.sql:1` |
| API client | Hono RPC, type-only server import | `hc<AppType>` with `import type { AppType } from '@repo/api'`. `@repo/api` is a devDependency of `api-client`. | Aligned | `packages/api-client/src/client.ts:1,10`; `packages/api-client/package.json:21` |
| Server state | TanStack Query | `@tanstack/react-query` 5.108.4; one `QueryClient` per provider mount | Aligned in part | `apps/expo/src/providers/queryProvider.tsx:4-14` |
| Auth, storage, realtime | Supabase Auth, Storage, Realtime | None. No `@supabase/supabase-js` in any manifest or in the lock; the lock holds only `@supabase/cli-*` binary packages for the Supabase CLI (`pnpm-lock.yaml:5640`). | Missing | absence sweep §4.7 |
| Messaging | Chatwoot with official Instagram and WhatsApp integrations | None | Missing | absence sweep §4.7 |
| Forms and validation | React Hook Form and Zod | react-hook-form 7.92.0, `@hookform/resolvers` 7.0.10, zod 4.6.6 in `packages/auth` only | Partial, demo only | `packages/auth/package.json` |
| Styling and UI | NativeWind and RN Reusables (proposed; respect actual repo) | Unistyles 3.3.0 with babel plugin. No NativeWind, Tailwind, Tamagui, RN Reusables or `StyleSheet.create`. | Deviation; allowed by AGENTS.md:32 | `apps/expo/babel.config.js:13`; `apps/expo/src/theme/unistyles.ts:22` |
| Local state | React state or context; Zustand only if needed | No Zustand; no state library | Aligned (nothing added) | manifests |
| Jobs | Worker when needed; BullMQ + Redis optional | No worker app, no queue, no Redis | Not started; acceptable per AGENTS.md:34 | `ls apps` shows `api`, `expo` only |
| Package manager | Bun preferred for new setups; retain the existing manager and lockfile | pnpm 10.11.1 (`packageManager`) with `pnpm-lock.yaml` (lockfileVersion 9.0); Node `>=24 <25` | Retained, per AGENTS.md:35 | `package.json:5-6,66`; `pnpm-lock.yaml:1` |
| Deployment | Static or hosted Expo web; native EAS builds; independently deployed Hono API; Docker optional | `web.output: 'static'`; EAS workflows manual; no API deploy config and no Dockerfile | Partial | `apps/expo/app.config.ts:79`; repo root listing |

### 3.2 Pinned versions at HEAD

Versions are from manifests unless marked "lock". A mismatch between manifest and lock is listed in §3.3.

| Package | Version | Where | Status |
|---|---|---|---|
| hono | 4.13.23 | `apps/api`, `packages/api-client` | Manifest and lock agree |
| @hono/zod-validator | 0.9.1 | `apps/api` | Agree |
| zod | 4.6.6 | `apps/api`, `packages/contracts`, `packages/auth` | Agree |
| drizzle-orm | 0.45.4 | `apps/api`, `packages/database` | Agree |
| drizzle-kit | 0.31.11 | `packages/database` (devDependency) | Agree |
| postgres (driver) | 4.2.0 | `packages/database` | Agree. Upstream release status not checked [NR]. |
| supabase (CLI npm wrapper) | ^3.5.0 | `apps/api` (devDependency) | This is the CLI, not the client SDK. `apps/api/package.json:28` |
| expo | manifest ~57.0.34; lock ~57.0.33 | `apps/expo`, `packages/ui`, `packages/auth`, `packages/api-client` | **Mismatch in 4 importers** |
| expo-router | manifest ~57.0.32; lock ~57.0.31 | `apps/expo` | **Mismatch** |
| react | `apps/expo` manifest 19.2.3; lock 19.3.1. `packages/ui` 19.3.1 (both). `packages/auth`, `packages/api-client` 19.2.3 (both). | see §3.3 | **Mismatch in `apps/expo`** |
| react-dom | 19.2.3 | `apps/expo` | Spec agrees; lock resolves it against react 19.3.1 (`pnpm-lock.yaml:5100`, `:11705`) |
| react-native | 0.86.3 | all app and package importers | Agree |
| @types/react | `apps/expo` ~19.3.3 (agree); `packages/ui` manifest ~19.2.18, lock ~19.3.3 | `packages/ui` | **Mismatch in `packages/ui`** |
| react-native-unistyles | 3.3.0 | `apps/expo`, `packages/ui`, `packages/auth` | Agree |
| @tanstack/react-query | 5.108.4 | `apps/expo`, `packages/auth` | Agree |
| @testing-library/react-native | 14.1.0 | test importers | Agree |
| jest / jest-expo | 29.7.0 / 57.0.6 | test importers | Agree (lock) |
| typescript | ~6.0.3 | root devDependencies | Agree |
| turbo | 2.11.11 | root devDependencies | Per notes 07/08, not re-read |
| pnpm (`packageManager`) | 10.11.1 | `package.json:66` | Declared |
| Node | `>=24 <25`; `.nvmrc` 24 | `package.json:5-6`; `.nvmrc` | Declared |

### 3.3 Manifest versus lockfile (verified)

A script in `/tmp` (outside the repo) parsed each importer's `specifier` entries in `pnpm-lock.yaml` and compared them with the workspace `package.json` dependency and devDependency maps. Result: 8 importers with dependency entries, 116 specifiers compared, 12 mismatches. `packages/theme` and `packages/utils` declare no dependencies and have `{}` importers. [V]

| # | Importer | Package | Manifest | Lock | Lock specifier line |
|---|---|---|---|---|---|
| 1 | apps/expo | react | 19.2.3 | 19.3.1 | `pnpm-lock.yaml:169` |
| 2 | apps/expo | expo | ~57.0.34 | ~57.0.33 | `:142` |
| 3 | apps/expo | expo-router | ~57.0.32 | ~57.0.31 | `:154` |
| 4 | apps/expo | @expo/metro-runtime | ~57.0.19 | ~57.0.18 | `:118` |
| 5 | apps/expo | expo-constants | ~57.0.25 | ~57.0.24 | `:145` |
| 6 | apps/expo | expo-dev-client | ~57.0.22 | ~57.0.21 | `:148` |
| 7 | apps/expo | expo-splash-screen | ~57.0.12 | ~57.0.11 | `:157` |
| 8 | apps/expo | expo-updates | ~57.0.29 | ~57.0.28 | `:166` |
| 9 | packages/api-client | expo | ~57.0.34 | ~57.0.33 | `:249` |
| 10 | packages/auth | expo | ~57.0.34 | ~57.0.33 | `:304` |
| 11 | packages/ui | expo | ~57.0.34 | ~57.0.33 | `:380` |
| 12 | packages/ui | @types/react | ~19.2.18 | ~19.3.3 | `:377` |

Also checked: the lock contains no `packages:` entry for `react@19.2.3` (the string appears 36 times as peer or snapshot references), although the `packages/auth` and `packages/api-client` importers resolve to `react 19.2.3`. The lock has no `expo@57.0.34` or `expo-router@57.0.32` entries. [V]

The frozen-lockfile consequence is [I][NR]: pnpm compares importer specifiers with manifests in frozen mode, so these mismatches should produce an outdated-lockfile error. No install was run.

Consumers of the frozen-install step: `.github/workflows/ci.yml` lines 29, 70, 94 and 112 (four jobs: quality, package-tests, app-tests, template-canary); `.github/workflows/native-build.yml` lines 42 and 67 (two jobs); and `scripts/verifyTemplate.mjs:88`. [V] The unified-inbox register states "four CI jobs". ci.yml has four, and native-build.yml adds two more that use the same setup action.

### 3.4 How the drift was introduced (commit trace)

Each commit's lock and manifests were extracted with `git archive` into `/tmp` and run through the same comparison as §3.3 (the repo itself was not modified). Commit subjects are abbreviated.

Two lines of history meet at the merge. The **branch line** is `50e878d` → `6309ef9` → `bdf00a6`. The **main line** is `d2fdaaf` → `7302cde` → `5a9afcc` (merge of dependabot PR #6). `8114aea` merges them with `bdf00a6` as first parent and `5a9afcc` as second.

| Commit | Line | Subject (date) | Effect on React and Expo pins | Mismatches (manifest vs lock) |
|---|---|---|---|---|
| `50e878d` | branch | move to repo/ (2026-12-01) | apps/expo react 19.2.3 in manifest and lock; expo ~57.0.33; expo-router ~57.0.31; @types/react ~19.2.18 | 0 (3 importers, 68 specifiers) |
| `6309ef9` | branch | setup backend drizzle etc (2026-12-02) | No React change; still 19.2.3 and @types/react ~19.2.18 in apps/expo and `packages/ui` | 0 (8 importers, 116 specifiers) |
| `bdf00a6` | branch | bumb version (2026-12-02) | apps/expo: expo ~57.0.34, expo-router ~57.0.32, metro-runtime, constants, dev-client, splash-screen, updates bumped in manifest. `packages/ui`, `auth`, `api-client`: expo ~57.0.34. Lock not changed. No React change (still 19.2.3). | 10 (8 importers, 116 specifiers; all Expo patch-level) |
| `7302cde` | main | Bump react and @types/react (2026-12-01) | apps/expo and `packages/ui` react 19.2.3 → 19.3.1; @types/react → ~19.3.3; lock changed in the same commit | 0 (3 importers, 68 specifiers) |
| `5a9afcc` | main | Merge pull request #6 from Seller-Suite/dependabot/… (2026-12-02) | React 19.3.1 in manifests and lock; @types/react ~19.3.3 | 0 (3 importers, 68 specifiers; no `apps/api` at this commit) |
| `8114aea` | merge | Merge branch 'main' of https://github.com/Seller-Suite/sellerdesk into refactor/rename-mobile-app-to-expo (2026-12-02) | Manifests from the branch line (react 19.2.3 in apps/expo; `packages/ui` @types/react ~19.2.18); lock from the main line (react 19.3.1; `packages/ui` @types/react ~19.3.3) | 12 (8 importers, 116 specifiers) |

[V] Neither parent alone has the React mismatch: `bdf00a6` is consistent for React, and `5a9afcc` is consistent throughout. The React and `@types/react` mismatches appear only in the merge result. This is a merge-resolution artifact [I]: manifests from one line and the lock from the other, with no regeneration of the combined state.

Related facts: `CHANGELOG.md` 1.0.2 (dated 2026-11-12) says the app was aligned to "Expo 57.0.33, Expo Router 57.0.31" and that React "is unchanged" (`CHANGELOG.md:9-12`). Those values match the lock, not the manifest. The changelog does not state the React version; "unchanged" is interpreted in light of the `test-renderer` line, which says newer releases "require React 19.3" (`CHANGELOG.md:14`) [I]. `CHANGELOG.md` has not changed since the initial commit `2d21699` [V].

## 4. Repository inventory

### 4.1 Workspace map

| Path | Kind | Status |
|---|---|---|
| `apps/api` | Hono HTTP service (`@repo/api`) | Exists; auth demo only |
| `apps/expo` | Expo app (`@repo/expo`) | Exists; template plus demo |
| `apps/worker` | Optional job runner | Absent (acceptable per AGENTS.md §3) |
| `packages/api-client` | Typed client and provider | Exists; no auth |
| `packages/auth` | Users demo screen, named `@repo/auth` | Exists; not authentication |
| `packages/contracts` | Zod schemas | Exists; auth schemas only |
| `packages/database` | Drizzle schema, client, migration | Exists; one table |
| `packages/theme` | Colour, type, spacing and radius tokens | Exists; not in AGENTS.md §3 |
| `packages/ui` | Seven primitives | Exists |
| `packages/utils` | `assertNever`, `clamp`, `isDefined` | Exists; no source imports |
| `packages/inbox`, `orders`, `products`, `customers`, `billing`, `settings`, `supabase`, `config`, `automations`, `analytics` | Feature and platform packages in AGENTS.md §3 | Absent |
| `docs/` | Template docs plus `unified-inbox/` | `unified-inbox/` is untracked |
| `scripts/` | Setup, generator, verification, tests | Exists |
| `.github/` | CI, native build, setup action | Exists |

[V] `ls apps` returns `api expo`; `ls packages` returns `api-client auth contracts database theme ui utils`. No `supabase/` or `Dockerfile` exists at the root.

### 4.2 apps/api

**Structure (verified file list).** `src/index.ts`, `src/app.ts`, `src/env.ts`, `src/middleware/cors.ts`, `src/middleware/errorHandler.ts`, `src/modules/auth/{authRoutes,authService,constants,types,usersRepository}.ts`, and tests `__tests__/env.test.ts` and `__tests__/modules/auth/auth.test.ts`. [V]

**Composition.** `index.ts` parses env, creates the database client, builds the app with `createApp({ corsOrigins, users })`, and default-exports `{ port, fetch }` (`apps/api/src/index.ts:7-18`). `app.ts` chains CORS, `onError`, `GET /health` and `route('/auth', …)` on one `Hono` instance, and exports `AppType = ReturnType<typeof createApp>` (`apps/api/src/app.ts:16-22`). [V]

**Routes.**

| Method and path | Auth | Validation and limits | Responses | Evidence |
|---|---|---|---|---|
| `GET /health` | None | None | `200 {status:'ok'}` | `app.ts:18` |
| `POST /auth` | None | `bodyLimit` 10 KiB (`MAX_BODY_BYTES`) returns 413 `payload_too_large`; `zValidator` on `createUserSchema` returns 400 `validation_failed` with field errors | `201` user; `409 email_taken` on duplicate (case-insensitive via normalisation) | `authRoutes.ts:12-50`; `constants.ts:3`; `packages/contracts/src/auth.ts:3-12` |
| `GET /auth` | None | Fixed limit 20 (`USER_LIST_LIMIT`); no cursor, offset or filters | `200 {users:[…]}` | `authRoutes.ts:52`; `constants.ts:1`; `usersRepository.ts:18-19` |

**Middleware and errors.** Only two middleware modules exist: CORS (`cors.ts`: origins from env, methods `GET, POST, OPTIONS`, `allowHeaders: ['Content-Type']` at line 7, `maxAge` 600) and the error handler. The error handler maps `HTTPException` to `{error:{code:'http_error', message}}`, and any other error to `500 {error:{code:'internal_error', message:'Something went wrong'}}`, logging only `error.name` (`errorHandler.ts`). The shared error body schema is `apiErrorSchema` (`packages/contracts/src/auth.ts:24-31`). [V]

**Environment.** `envSchema` (`apps/api/src/env.ts:4-6`): `DATABASE_URL` (required, min length 1), `API_PORT` (int, positive, default 3001), `CORS_ORIGIN` (default `http://localhost:8081`), parsed by `parseEnv`, with `parseCorsOrigins` at `env.ts:15`. Zod strips unknown keys. There is no validation for any Supabase or Chatwoot variable, because none exists. [V]

**Database wiring.** `createDatabase(env.DATABASE_URL)` at `index.ts:8`. The client is `postgres(url, { max: 10, prepare: false })` (`packages/database/src/client.ts:7`), wrapped by Drizzle with the schema. No transactions, no session settings and no per-request role or claims appear in the API. [V]

**Scripts.** `dev` = `bun --watch src/index.ts` and `start` = `bun src/index.ts` (`apps/api/package.json:9-10`). `build`, `typecheck` = `tsc --noEmit`; `test` = `jest --runInBand`. [V]

**Tests.** `auth.test.ts` covers the auth routes with an in-memory repository, using `createMemoryRepository` [V: file and helper]; the test list per notes 07/08. The Drizzle repository `usersRepository.ts` has no database integration test (per notes 07/08, not re-read).

### 4.3 packages/database

- `src/client.ts:5-11`: `createDatabase(url)` returns `{ db, close }`. Lazy connection (postgres.js connects on first query) [I]. [V for the code]
- `src/schema/users.ts:4-16`: table `users` with `id uuid` (default `gen_random_uuid()`), `name text not null`, `email text not null`, `created_at timestamptz not null default now()`. Unique index `users_email_unique` on `email` (line 13). Check constraint `users_email_normalized` requiring `email = lower(btrim(email))` (line 14). [V]
- No `workspace_id`, no tenant column, no foreign key to an auth identity, no enums, no roles, no memberships. [V]
- `drizzle/0000_yummy_sabra.sql`: one `CREATE TABLE users` plus the check and unique index. [V]
- `drizzle.config.ts:8`: `url: process.env.DATABASE_URL ?? ''`. An unset value is not rejected at config load. [V]
- `package.json:15-16`: `db:generate` runs `drizzle-kit generate`; `db:migrate` runs drizzle-kit with `--env-file-if-exists=../../apps/api/.env`. So migrations read the API's local env file, `apps/api/.env` (exists locally; git-ignored at `.gitignore:11`; contents not read) [V].
- No seed script and no RLS, policy or `supabase/` configuration. [V]

### 4.4 Shared packages

| Package | Public surface | Consumers | Status against AGENTS.md |
|---|---|---|---|
| `@repo/contracts` | `createUserSchema` (name 1–100 chars; email trimmed, lowercased, max 254, valid email), `CreateUserInput`, `userSchema`, `UserDto`, `apiErrorSchema`, `ApiErrorBody` (`src/auth.ts:3-31`) | `apps/api`, `packages/api-client`, `packages/auth` | Auth schemas only. No entity schemas for conversations, orders, products or customers. |
| `@repo/api-client` | `createApiClient(baseUrl, {fetch?})` returns `hc<AppType>` (`src/client.ts:10`); `ApiError`, `toApiError` (`errors.ts:3,20,28`); `ApiClientProvider`, `useApiClient` (`provider.tsx:11,15-19`) | `apps/expo` | Typed transport present. **No Authorization header, no session read, no workspace header, no query keys.** AGENTS.md §5 requires auth headers here. |
| `@repo/auth` | Exports `AuthScreen` only (`src/index.ts`). `usersQueryKey = ['users']` (`src/constants.ts:1`); `useUsers` (`hooks/useUsers.ts:11`); `useCreateUser` invalidates `usersQueryKey` (`hooks/useCreateUser.ts:21`). Copy: "Saved straight to the database for now." (`src/screens/authScreen.tsx:55`) | `apps/expo` route `/auth` | **Users demo, not sign-in.** The name collides with the planned auth area. Query key has no workspace segment. |
| `@repo/ui` | `Button`, `Card`, `FormField`, `Pressable`, `Screen`, `Text`, `TextInput` (`src/index.ts:1-7`). Peer `react-native-unistyles >=3.3.0` (`package.json:20-24`). | `apps/expo`, `packages/auth` | Seven primitives. No Avatar, Badge, Tabs, Search, Menu, Modal, Sheet, Skeleton, EmptyState, Toast, IconButton, Switch, list row, Composer or message bubble (see §5.5). |
| `@repo/theme` | `lightColors`, `darkColors` (identical key sets), `breakpoints`, `radius`, `shadows`, `spacing`, `space`, `typography`, `lightTheme`, `darkTheme` | `packages/ui`, `apps/expo` | Exists; not listed in AGENTS.md §3. No lavender or purple token (§5.5). |
| `@repo/utils` | `assertNever`, `clamp`, `isDefined`, each with a test | Declared by `apps/expo` and `packages/ui`; **no source file imports it** [V] | Dead dependency today. |
| `@repo/database` | `createDatabase`, schema (`users`) | `apps/api` only | Server-only by convention. Nothing in lint prevents a client import (§5.6). |

### 4.5 apps/expo

**Routes** (`apps/expo/src/app/`; AGENTS.md §3 shows `apps/expo/app/`, see §6). [V]

| File | Renders | Notes |
|---|---|---|
| `_layout.tsx` | Root `Stack` with `index` titled "SellerDesk" (line 29) and `auth` titled "Auth" (line 30). Creates the API client (lines 15–16), wraps `QueryProvider` and `ApiClientProvider` (lines 20–21). `StatusBar`. Exports `ErrorBoundary` → `RootErrorScreen`. | The only navigator. No auth gate, no workspace context, no tabs or drawer. |
| `index.tsx` | `Screen` with `Text` "Hello, world" (`index.tsx:7`). | Template placeholder. Maestro asserts the same text (`apps/expo/.maestro/smoke.yml:5`). |
| `auth.tsx` | `export { AuthScreen as default } from '@repo/auth'`. | Thin adapter, the pattern AGENTS.md §3 describes. Exposes the demo write path to users. |
| `+not-found.tsx`, `+html.tsx` | Not-found and web HTML shell. | Not-found copy is template text (per notes 07/08, not re-read). |

**App-shell code.** `src/screens/rootError/` (error screen) and `src/observability/errorReporter.ts` [V]. `src/lib/apiUrl.ts`: `resolveApiUrl(value, isDev)` returns the configured value, falls back to `http://localhost:3001` in development, and throws `EXPO_PUBLIC_API_URL must be set for non-development builds.` (`apiUrl.ts:3,14`). `src/providers/queryProvider.tsx`: `createQueryClient()` sets `queries: { retry: 1, staleTime: 30_000 }` and `mutations: { retry: false }` (lines 4–8); the client is created with `useState` (line 14). [V]

**Configuration** (`apps/expo/app.config.ts`). `orientation: 'portrait'` (line 60); `userInterfaceStyle: 'automatic'` (63); `ios.supportsTablet: true` (67), so iPad is also portrait-locked; `web.output: 'static'` (79); `experiments.reactCompiler: true` (95); `experiments.typedRoutes: true` (96). Production builds throw unless bundle identifier, Android package and EAS project ID are set and not placeholders (lines 37, 41, 46). Template defaults are `appName: 'Expo Turbo Starter'` (line 16) and `com.example.expoturbostarter` (line 15). [V]

**Styling.** `babel.config.js:13` registers the Unistyles plugin. `src/theme/unistyles.ts:22` sets `adaptiveThemes: true` and declares the theme types at line 4. `declare module 'react-native-unistyles'` blocks also appear in `packages/ui/src/unistyles.d.ts:3` and `packages/auth/src/unistyles.d.ts:3`, which AGENTS.md §10.3 asks to avoid (duplicate types). No `StyleSheet.create`, no `Platform` import, no `.web.tsx` or `.native.tsx` file exists in `apps` or `packages` source. No `testID` appears in source. No `useWindowDimensions` or `UnistylesRuntime` read exists, so the breakpoint tokens are registered but unused. [V]

**Tests.** Jest with `jest-expo` 57.0.6 presets. Files: `__tests__/config/appIdentity.test.ts`, `lib/apiUrl.test.ts`, `navigation/linking.test.ts` (which imports the private path `expo-router/build/fork/getPathFromState`, line 1), `providers/queryProvider.test.tsx`, and `screens/rootError/rootErrorScreen.test.tsx`. [V] Maestro has one flow (`smoke.yml`) that runs only in the EAS e2e workflow (per notes 07/08, not re-read).

### 4.6 Tooling and CI

**Root scripts** (`package.json`). `dev` = `turbo run dev --ui=tui --filter=@repo/api --filter=@repo/expo` (line 10). `check` = format check, build packages, lint, typecheck, test, expo config (line 42). `generate` = `node scripts/generate.mjs` (line 44). `setup` (line 43). `verify:template` (line 41). `check:workflows` (line 40). `db:generate` and `db:migrate` (lines 22–23). `test:scripts` uses `node --test`. [V]

**Turbo** (`turbo.json`). `globalDependencies`: eslint, prettier and `tsconfig.base.json`. `globalEnv` lists `ANDROID_PACKAGE, API_PORT, APP_NAME, APP_SCHEME, APP_SLUG, CORS_ORIGIN, DATABASE_URL, EAS_PROJECT_ID, EXPO_PUBLIC_API_URL, IOS_BUNDLE_IDENTIFIER` (lines 4–15). [V]

**ESLint** (`eslint.config.mjs`). Base `eslint-config-expo` flat config, plus `turbo/no-undeclared-env-vars: 'error'` (line 27). `no-restricted-imports` for packages (block starts line 37) and apps (line 57) forbids deep imports of the form `@repo/*/*` (lines 44, 64). [V] Not configured: `consistent-type-imports` (absent), filename casing, import-cycle detection, feature-to-feature rules, a rule keeping tests out of `src/`, or a rule blocking `@repo/database` or `@repo/api` imports from client code. [V]

**TypeScript** (`tsconfig.base.json`, per notes 07/08 for flags). `apps/expo/tsconfig.json` extends `expo/tsconfig.base`, not the root base, so root flags such as `noUncheckedIndexedAccess` do not apply unless Expo's base sets them [V for the extends clause; the Expo base contents were not read, so this is unresolved].

**CI** (`.github/workflows/ci.yml`). Triggers: push to `main` (lines 4–5), all pull requests (line 6), manual dispatch (line 7), weekly schedule (lines 8–9). Jobs and their line numbers: `quality` (19), `package-tests` (60), `app-tests` (84), `template-canary` (102), `dependency-review` (117), `secret-scan` (139). [V] `quality` runs format check, build packages, lint, typecheck, Expo config, Expo doctor, workflow validation, web export with `EXPO_PUBLIC_API_URL=http://localhost:3001` (line 55) and dependency audit. [V for the step names via line structure; full step list per notes 07/08]

**Setup action.** `.github/actions/setup/action.yml:18` runs `pnpm install --frozen-lockfile`. [V] Used by `ci.yml:29,70,94,112` and `native-build.yml:42,67`. [V]

**Native build** (`native-build.yml`). Triggers on pull requests with path filters (`native-build.yml:5-6`). Runs Android and iOS builds (per notes 07/08 for details).

**Generator** (`scripts/generate.mjs`, `pnpm generate package <name> [--kind react-native]`). Writes `src/index.test.ts` (line 228), a jest config without `testMatch` (per notes 07/08), and `lint: 'eslint src --max-warnings=0'` (line 17). The generator's own test asserts the `src/index.test.ts` path (`scripts/__tests__/generate.test.mjs:75`). [V] These conflict with AGENTS.md §3 and §10 (§6, X6).

**Template scripts.** `scripts/initializeTemplate.mjs` (`pnpm setup`) rewrites identity values. `scripts/verifyTemplate.mjs` copies the repo, runs setup, reruns it, then runs `pnpm install --frozen-lockfile` (line 88) and the full check. [V]

**Release.** No `.changeset/` directory exists and `package.json` does not reference changesets [V]. `docs/adding-changesets.md` exists and describes an optional tool that is not installed [V for file existence; content per notes 07/08]. `CHANGELOG.md` has no entry for the backend work [V: no match for `api`, `drizzle`, `hono`, `database` or `supabase` in the file].

**Identity.** `.template-initialized.json:2-9` records `templateVersion 1.0.2`, `repoName expo-turbo-starter`, `appName "Expo Turbo Starter"`, `appSlug` and `appScheme` `expo-turbo-starter`, and `iosBundleId` and `androidPackage` `com.example.expoturbostarter`. [V]

**Environment names** (`.env.example`, names only). `APP_NAME`, `APP_SLUG`, `APP_SCHEME`, `IOS_BUNDLE_IDENTIFIER`, `ANDROID_PACKAGE`, commented `APP_ENV` and `EAS_PROJECT_ID`, `DATABASE_URL`, `API_PORT`, `CORS_ORIGIN`, `EXPO_PUBLIC_API_URL`. [V] No Supabase, Chatwoot, storage or JWT-related name exists.

### 4.7 Absence sweep

Command class: a case-insensitive search for `chatwoot`, `supabase`, `workspace_id`, `inbox`, `realtime`, `membership` and `tenant` across `apps`, `packages`, `scripts`, `docs` (excluding `docs/unified-inbox/`), `.github`, `turbo.json`, root manifests, ESLint and TypeScript configs, README, AGENTS.md and CHANGELOG, excluding lockfile, `node_modules`, `coverage`, `.turbo`, `.expo`, `dist`. [V]

Matches were limited to: `AGENTS.md`; root `package.json:69` (`supabase` in `onlyBuiltDependencies`); and `apps/api/package.json:28` (`supabase` CLI devDependency). Zero Chatwoot code, configuration or documentation exists. Zero Supabase client, realtime, inbox or tenant code exists.

Also absent from workspace manifests [V, by name search]: `next`, `express`, `@nestjs/core`, `prisma`, `@prisma/client`, `zustand`, `@supabase/supabase-js`, `nativewind`, `tailwindcss`, `@rn-primitives/*`, `bun-types`, `jose`, `@hono/node-server`. None of the disallowed frameworks in AGENTS.md §2 is a dependency.

Also absent from source [V]: `AppState`, `NetInfo`, `focusManager`, `onlineManager`, `FlatList`, `SectionList`, `FlashList`, `useWindowDimensions`, `UnistylesRuntime`, `StyleSheet.create`, `Platform`, `testID`. `ScrollView` appears only in `packages/ui/src/screen/screen.tsx:2,5,17` among the UI sources searched.

### 4.8 Per notes 07/08, not re-read

| Item | Source | Status |
|---|---|---|
| Jest coverage thresholds: api 90, expo 90, api-client 90, auth 90, ui branches 70 and lines 90, contracts, database, theme, utils 100 | notes 07 §4.5, 08 §4 | Not re-read |
| Test-case counts per package (expo 13, ui 9, auth 6, api-client 6, theme 1, utils 4, contracts 8) | note 08 §4 | Not re-read |
| ESLint probe: deep imports blocked at any depth; root `@repo/database` import from `apps/api` allowed | note 07 §4.3 | Not re-run |
| `tsconfig.base.json` flags (`strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `isolatedModules`, `moduleResolution: Bundler`) | note 07 §4.4 | Not re-read |
| `ui` component details (Button sizes 40/48/56; Pressable opacity 0.72; TextInput minimum height 48) and `Screen` padding | note 08 §3.2 | Not re-read |
| Typography, spacing and radius values; two spacing APIs (`spacing` and `space`) | note 08 §3.1 | Not re-read |
| `+not-found.tsx` copy "Return to the starter" | note 08 §2 | Not re-read |
| EAS profiles and workflows (`production.yml`, `e2e.yml`); manual release process | notes 07 §4.7, 08 §7 | Not re-read |
| `docs/releasing.md` and `docs/upgrading.md` content | note 07 §4.7 | Not re-read |
| PR template: Summary, validation checklist, no ticket or issue section | note 07 §4.10 | Not re-read |
| `react-native-edge-to-edge` flagged as unmaintained | note 08 §11, Q4 | Not re-read |

## 5. Gap analysis

### 5.1 Layout gaps against AGENTS.md §3

| AGENTS.md target | State at HEAD | Evidence |
|---|---|---|
| `apps/expo/app/` routes | `apps/expo/src/app/` | §4.5 |
| `apps/api/src/middleware/` (cors, auth, logging, request ID, rate limit) | cors and errorHandler only | §4.2 |
| `apps/api/src/modules/{workspaces, inbox, customers, products, inventory, orders, billing, integrations}` | Only `auth` | §4.2 |
| `apps/api/src/webhooks/` | Absent | §4.1 |
| `packages/{inbox, orders, products, customers, billing, settings}` | Absent | §4.1 |
| `packages/supabase` (platform-safe client; server isolated) | Absent; no Supabase SDK | §4.7 |
| `packages/config` (shared TS and lint configs) | Absent; configs live at root | root listing |
| `packages/{automations, analytics}` (P1) | Absent; acceptable per AGENTS.md:74-75 | AGENTS.md |
| `packages/ui`, `api-client`, `contracts`, `database`, `utils` | Present; partial as described in §4.4 | §4.4 |
| `packages/auth`, `packages/theme` | Present but not in AGENTS.md §3 list; `auth` is a demo | §4.4 |

### 5.2 Prerequisites an inbox needs (against AGENTS.md §4–5 and §7)

| Need | AGENTS.md reference | Current state | Evidence |
|---|---|---|---|
| Workspace and membership model, server-side resolution from the authenticated user; never trust a client workspace ID | §4 L123–124; §11 | Absent. No table, column or middleware. | §4.3; §4.7 |
| Token verification (Supabase Auth, validated server-side) | §4 L123; §11 | Absent. No JWT library in manifests (checked `jose`, `jsonwebtoken`, `jwks-rsa`, `jwt-decode`, `@supabase/*`). `jose` 6.2.19 is in the lock only as a dependency of `supabase@3.5.0` (`pnpm-lock.yaml:12317`). | §4.7 |
| Access control on existing routes | §4 L130 (avoid exposing sensitive data) | Both `/auth` routes are open. `GET` returns emails. | §5.3 |
| Tenant-scoped entities with foreign keys and indexes | §4 L124 | `users` has no tenant column. | §4.3 |
| Row-level security or explicit server authorisation for a direct Postgres role | §4 L124 | No RLS, no policies, role unknown | §4.3; §7 Q4 |
| Authorization header in the API client, session read, workspace header | §5 L140 | Absent | §4.4 |
| CORS allowed headers for bearer tokens from browsers | §4 L123 (implied); §5 | `allowHeaders: ['Content-Type']` only (`cors.ts:7`). A bearer header from the web client would need a CORS change [I]. | `apps/api/src/middleware/cors.ts:7` |
| Workspace-scoped query keys (for example `['orders', workspaceId, filters]`) | §5 L139 | `usersQueryKey = ['users']` only | `packages/auth/src/constants.ts:1` |
| Cache isolation on logout and workspace change | §5 L139 | Absent. No `clear` path in provider or client. | §4.4 |
| Cursor pagination helper for message lists | §4 L130; §5 | Absent. Fixed limit 20 on `GET /auth`. | `constants.ts:1` |
| Chatwoot adapter, provider config, identifier mapping | §7 L193 | Absent | §4.7 |
| Idempotent webhook ingestion with raw-body verification | §4 L131 | Absent. No webhook route, no raw-body handling, no event store. The only body handling is the per-route `bodyLimit` on `POST /auth` (`authRoutes.ts:14`). | §4.2 |
| Projection tables for conversations, messages, read state, customers, identities, tags, notes, orders | §4 L125; §7 L193 | Absent | §4.3 |
| Realtime channel with authorised subscriptions and reconnect refetch | §5 L143 | Absent; no Realtime client and no focus or network wiring | §4.7 |
| Message dedupe and optimistic send with pending, sent, failed states | §5 L144 | Absent | §4.7 |
| Inbox route and navigation shell | §6; §7 | Absent. One `Stack` with `index` and `auth` only. | §4.5 |
| Private storage and signed URLs for attachments; upload size and type validation | §4 L132 | Absent. No storage client or config names. | §4.6 |
| Expo static-export safety for authenticated routes | §3 L118 | `web.output: 'static'` (`app.config.ts:79`) and CI runs `export:web`. Module-scope browser access in an inbox route would break that export [I]. | §4.5; §4.6 |
| Responsive shell (desktop three-pane, mobile stack) | §6; §9 L217 | Absent. Breakpoint tokens exist but are unused. Portrait lock including iPad. | §4.5 |
| Real data and states (loading, empty, error) | §9 L220–221 | No inbox data exists; the only data path is the demo users list. | §4.4 |

### 5.3 Access control and exposure (verified)

| Route | Access check | Data returned or accepted | Evidence |
|---|---|---|---|
| `GET /auth` | None | Up to 20 rows from `db.select()` on `users`, which includes all four columns: `id`, `name`, `email`, `createdAt` | `authRoutes.ts:52`; `usersRepository.ts:18-19`; `constants.ts:1` |
| `POST /auth` | None | Accepts name and email; creates a row. Body limit 10 KiB. Returns the created user on 201. | `authRoutes.ts:12-50` |
| `GET /health` | None | `{status:'ok'}` | `app.ts:18` |

- Browser CORS applies only to cross-origin browser requests. It does not stop a non-browser client (curl, server-to-server) from calling `GET /auth` [I]. The default allowed origin is `http://localhost:8081` (`env.ts:6`).
- The API has no rate limiting middleware [V: middleware directory lists only cors and errorHandler].
- The frontend `/auth` route calls the same `POST` path, so the open write path is reachable from the app [V: `apps/expo/src/app/auth.tsx`; `packages/auth/src/hooks/useCreateUser.ts:13` calls `client.auth.$post`].
- AGENTS.md §4 requires avoiding "exposing sensitive data" and §10.4 requires tests for API authorisation. No authorisation test exists [V: no `401`, `403` or authorisation strings in the API, package or app tests]. The auth tests cover validation, duplicates, body size and CORS (per notes 07/08).

### 5.4 Client state, session and realtime

- `QueryProvider` creates one client per provider mount with `useState`, sets `queries.retry 1`, `staleTime 30_000`, `mutations.retry false` [V: `queryProvider.tsx:4-14`]. Good match to AGENTS.md §5 retry guidance. Missing: focus and online managers (no `focusManager` or `onlineManager` matches in source), query persistence, and cache clearing.
- The root layout creates the API client once with `useState` and passes it through `ApiClientProvider` [V: `_layout.tsx:15-16, 20-21`]. No auth gate, so every route is reachable without a session.
- AGENTS.md §5 requires optimistic rollback for low-risk actions, pending and failed states for messages, and no automatic retry of non-idempotent mutations. The mutation default `retry: false` is compatible with the last point; the rest has no code.

### 5.5 UI primitives and theme

**Primitives present** (`packages/ui/src/index.ts:1-7`): Button, Card, FormField, Pressable, Screen, Text, TextInput.

**Primitives absent** (AGENTS.md §9 and §7; verified against the export list): Avatar, channel badge, count badge, tabs or segmented control with counts, search input, popover or menu, modal or dialog, bottom sheet, resizable divider with keyboard alternative, split-pane layout (`Screen` is a `ScrollView`, `screen.tsx:2,5,17`), skeleton, empty state, toast or banner, icon set and icon button, switch, checkbox, select, list row, collapsible section, chip, tooltip, message bubble, composer, floating bottom navigation, sidebar item.

**Theme tokens** (`packages/theme/src/colors.ts`). Light keys: background `#F6F7FB`, surface `#FFFFFF`, surfaceMuted `#EEF1F6`, text `#171A21`, mutedText `#626A79`, border `#DCE1EA`, primary `#4F46E5`, onPrimary `#FFFFFF`, success `#16803A`, warning `#A15C00`, danger `#C52A32`, focus `#818CF8` (lines 2–13). Dark keys: background `#0D1017`, surface `#171B24`, surfaceMuted `#222836`, text `#F5F7FB`, mutedText `#AAB2C2`, border `#303849`, primary `#A5B4FC`, onPrimary `#171A21`, success `#57C878`, warning `#F5B84B`, danger `#FF7A81`, focus `#C7D2FE` (lines 19–30). [V]

**Lavender or purple token.** None. A search for `lavender`, `purple` and `violet` across `packages` and `apps` returns no match. The closest value is focus `#818CF8`, which is a lighter indigo. [V]

**Computed contrast ratios** (WCAG 2.x relative luminance; computed in a `node -e` expression in `/tmp`, not in the repo). Reference thresholds: 4.5:1 for normal text, 3:1 for non-text UI components such as focus indicators and input boundaries (WCAG 1.4.11) [I for threshold citation].

| Pair | Ratio | Reference | Result |
|---|---|---|---|
| Light: text on background | 16.26:1 | 4.5 | Pass |
| Light: mutedText on background | 5.09:1 | 4.5 | Pass |
| Light: mutedText on surface | 5.44:1 | 4.5 | Pass |
| Light: onPrimary on primary | 6.29:1 | 4.5 | Pass |
| Light: success, warning, danger on surface | 5.02, 5.19, 5.60 | 4.5 | Pass |
| **Light: focus on surface** | **2.98:1** | 3.0 | **Fail** |
| **Light: focus on background** | **2.79:1** | 3.0 | **Fail** |
| **Light: border on surface** | **1.31:1** | 3.0 | **Fail** for input boundaries |
| Dark: text on background | 17.74:1 | 4.5 | Pass |
| Dark: mutedText on background | 8.93:1 | 4.5 | Pass |
| Dark: danger on surface | 6.85:1 | 4.5 | Pass |
| Dark: focus on background | 12.76:1 | 3.0 | Pass |
| **Dark: border on surface** | **1.47:1** | 3.0 | **Fail** for input boundaries |

The focus token has no consumer: a search for `focus` in `packages/ui/src`, `packages/auth/src` and `apps/expo/src` returns no reference [V]. The contrast figures are arithmetic from the palette values above.

**Typography, spacing and radius** are described in notes 07/08 only (§4.8).

### 5.6 Enforcement and configuration gaps

- **Lint.** No `consistent-type-imports`, filename casing, import-cycle, feature-boundary or test-location rule (§4.6). The deep-import rule is the only architecture rule. [V]
- **Client-side server imports.** `no-restricted-imports` blocks `@repo/*/*` deep paths only. A root import of `@repo/database` or `@repo/api` from `apps/expo` is not blocked by these rules [I from the rule text]. `@repo/api` is a devDependency of `api-client` (`packages/api-client/package.json:21`), so a runtime import would not resolve for a consumer outside the workspace [I].
- **Configuration.** `.env.example` and `turbo.json` contain no Supabase, Chatwoot, storage or JWT names. Categories that are absent: Supabase project URL and client key; server-side service credentials; Chatwoot base URL, platform or API credentials, account identifier and webhook secret; storage configuration; token-verification settings. Any new environment name must be added to `turbo.json` `globalEnv` before code reads it, because `turbo/no-undeclared-env-vars` is an error (`eslint.config.mjs:27`) [V].
- **Runtime checks.** No CI job boots the API, runs a Postgres service or checks migration drift. The `apps/api` auth tests use an in-memory repository [V: `auth.test.ts`, `createMemoryRepository`].
- **Generator.** `pnpm generate package` output needs manual correction before use: test location, `testMatch`, lint scope, and dependency versions copied from `apps/expo` (which carries the drifted React pin) [V for the generator lines cited in §4.6].

## 6. Contradictions between AGENTS.md and the repository

| ID | AGENTS.md says | Repository says | Classification |
|---|---|---|---|
| X1 | Bun is preferred for new setups and the existing manager should be retained (AGENTS.md:24, 35). "Do not assume all npm packages work identically on Bun." (AGENTS.md:38) | pnpm 10.11.1 and Node 24 for all tooling and CI. Bun appears only in `apps/api` `dev` and `start` (`apps/api/package.json:9-10`). `docs/architecture.md:25` says the API "runs on Bun". The README and CONTRIBUTING do not mention installing Bun. | The "retain" clause resolves the package manager. The API runtime is undecided and not exercised in CI. |
| X2 | NativeWind and React Native Reusables, "proposed; respect actual repo choices" (AGENTS.md:32) | Unistyles 3.3.0 only | Explicitly invites the actual choice. Table row conflicts with the text. |
| X3 | Routes at `apps/expo/app/` (AGENTS.md:47, 91) | Routes at `apps/expo/src/app/` | Layout conflict. |
| X4 | Package list (AGENTS.md:69-83) | Seven packages present (`api-client`, `auth`, `contracts`, `database`, `theme`, `ui`, `utils`). `auth` and `theme` are not in the list. `inbox`, `orders`, `products`, `customers`, `billing`, `settings`, `supabase` and `config` are absent. | Stale list, or pending. |
| X5 | API modules `workspaces`, `inbox`, `customers`, `products`, `inventory`, `orders`, `billing`, `integrations`, and `webhooks/` (AGENTS.md:56-66) | Only `auth` | Not yet built. Not a contradiction of behaviour; a gap. |
| X6 | Tests only in root `__tests__/`, never in `src/`; Jest runs only `__tests__/**` (AGENTS.md:116, 229 §10.4) | `README.md:168` "Tests live beside the code"; `docs/working-with-agents.md:81` "add a colocated behavior test"; `scripts/generate.mjs:228` writes `src/index.test.ts`; `scripts/__tests__/generate.test.mjs:75` asserts it | **Direct conflict.** Agents following the docs will violate AGENTS.md. |
| X7 | Camel-case file names inside `src/` and `__tests__/` (AGENTS.md:114) | `packages/api-client/__tests__/api-client.test.tsx` is kebab-case. Not lint-enforced. | Minor. |
| X8 | Supabase Auth, Storage and Realtime; workspace membership resolved server-side; RLS for client-exposed resources (AGENTS.md:29, 123-124) | None present | Not yet built. |
| X9 | Paginate lists; cursor for messages (AGENTS.md:130) | `GET /auth` fixed at 20, no cursor (`constants.ts:1`) | Not yet built. |
| X10 | Avoid exposing sensitive data (AGENTS.md:130) | `GET /auth` returns emails of all users to any caller (`authRoutes.ts:52`) | **Direct conflict.** |
| X11 | Soft lavender or purple accents; preserve the approved design language (AGENTS.md:171, 217) | Primary indigo `#4F46E5`; no lavender token (`colors.ts:8`) | Not yet built. AGENTS.md:217 also says not to invent a palette from mockup pixels; tokens need sign-off. |
| X12 | `packages/auth` is not listed in AGENTS.md §3 | `@repo/auth` is a users demo ("Saved straight to the database for now.") | Name collides with the planned auth area. |
| X13 | `packages/theme` is not listed in AGENTS.md §3 | Present and used by `ui` and `apps/expo` | Undocumented package. |
| X14 | Desktop sidebar and mobile floating navigation (AGENTS.md:155-163) | Stack only (`_layout.tsx:22-31`) | Not yet built. |
| X15 | Expo Router owns workspace context and auth gates (AGENTS.md:91) | No gate, no context | Not yet built. |
| X16 | Base branch not named (AGENTS.md has no branch rule) | `main` is the only integration branch; `develop` does not exist. CI runs on push to `main` and on all pull requests (`ci.yml:4-6`). | Gap in AGENTS.md. |
| X17 | `README.md:8` says "three small shared packages"; `README.md:9` says "Auth, data fetching, analytics… left to you" | Seven packages plus API and database; auth is a demo | Stale template text. |
| X18 | Product name SellerDesk (AGENTS.md title) | `.template-initialized.json` records `expo-turbo-starter`; `app.config.ts` defaults are template values (`app.config.ts:15-16`) | Identity not yet replaced. Register R7. |
| X19 | Changelog history for the template (`CHANGELOG.md`) | 1.0.2 records Expo 57.0.33 and Router 57.0.31, matching the lock but not the manifests (§3.4) | Stale relative to manifests. |
| X20 | Four CI jobs run frozen install (register §1, per the decision register) | `ci.yml` has four frozen-install jobs; `native-build.yml` adds two more | Register undercounts by two. |

## 7. Open questions

These questions need an owner's answer. The register and AGENTS.md §11 hold the authoritative open list. Sources are in brackets.

1. Which React pin is intended: 19.2.3 (manifests of `apps/expo`, `auth`, `api-client`) or 19.3.1 (lock, `packages/ui`)? Which Expo patch: 57.0.33 or 57.0.34? Regenerate the lock from the chosen manifests and confirm `pnpm install --frozen-lockfile` in a clean clone with registry access. [AGENTS.md:236; §3.3; no install was attempted.]
2. Does `expo install --check` or `expo-doctor` expect a specific React for Expo SDK 57? [§3.3; CHANGELOG 1.0.2]
3. Is Bun a required developer tool? Will the API run in production on Bun or Node? No Dockerfile or deployment config exists. [AGENTS.md:240; X1]
4. Which Postgres role does `DATABASE_URL` use? Is a transaction pooler in use? `prepare: false` suggests one [I]. A superuser bypasses RLS. [AGENTS.md:124]
5. Is `postgres` 4.2.0 the intended driver release? Not checked upstream. [NR]
6. Is `GET /auth` intentional for the demo? Who owns the decision to keep or remove the demo route and the open `POST /auth`? [§5.3; AGENTS.md §9 on demo data]
7. Are the native identifiers and EAS project ID owned, and when is `.template-initialized.json` refreshed? [X18; `app.config.ts:37-46`]
8. Which base branch do pull requests target? `main` is the only integration branch in this repository. [X16]
9. Where do workspace, membership and role tables live? Is Supabase Auth the identity source, and does `users` link to it or get replaced? [AGENTS.md:237; §5.2]
10. Will conversation and message data be stored in Postgres through Drizzle, or only referenced by provider IDs? [AGENTS.md:193, 238]
11. Should `packages/auth` be renamed or retired to free the name? [X12; register R4]
12. Desktop shell approach: custom layout on `Stack`, or Expo Router `Tabs` or `Slot`? Must tablets be landscape-capable, given `orientation: 'portrait'` and `supportsTablet: true`? [app.config.ts:60,67; AGENTS.md:175]
13. Expo web output: `static` or `single` for an authenticated application? [app.config.ts:79; §5.2; [I] on static pre-rendering]
14. Who signs off the lavender and purple accent set, channel colours, focus ring and border contrast? [AGENTS.md:217; §5.5]
15. Does "All" include resolved and snoozed conversations? [AGENTS.md:172]
16. What is the "order draft card" in the product sources? [§2.6]
17. Is `react-native-edge-to-edge` acceptable for the next SDK upgrade, given the changelog flags it? [per notes 07/08]
18. Does the Expo base tsconfig enable `noUncheckedIndexedAccess`? The base was not read. [§4.6; unresolved]
19. Does `@hookform/resolvers` 7.0.10 work with zod 4.6.6? [§4.8]
20. Should `@repo/utils` be used or removed? It has no consumers. [§4.4]

## 8. Reuse assessment

Status key: **As-is** means reusable without change. **Fix first** means reusable after the named fix. **Caveat** means reusable for the pattern but not the implementation.

| Asset | Location | Status | Notes and caveats |
|---|---|---|---|
| Module factory pattern | `apps/api/src/app.ts:14-20`; `modules/auth/authRoutes.ts`, `authService.ts`, `types.ts` | As-is for the pattern | `createAuthRoutes(service)`, `createAuthService(repo)`, and a repository interface in `types.ts`. `AppDependencies` must gain one field per module. Tested with an in-memory repository. |
| Hono RPC typing | `apps/api/src/app.ts:21` (`AppType`); `packages/api-client/src/client.ts:1,10` | As-is | Each route must be chained on the same `Hono` instance so `AppType` carries it. The `@repo/api` dependency is a devDependency of `api-client` (`package.json:21`). |
| Zod request validator | `authRoutes.ts` (`zValidator` with `createUserSchema`); `@hono/zod-validator` 0.9.1 | As-is | The 400 response shape `validation_failed` with `fields` is reusable. Only one route exercises it. |
| Error envelope | `apps/api/src/middleware/errorHandler.ts`; `packages/contracts/src/auth.ts:24-31`; `packages/api-client/src/errors.ts:3,20,28` | As-is | `code` is a free string; no typed catalogue. Client fallback is `unknown_error`. Unhandled errors log only `error.name`. |
| Per-route body limit | `authRoutes.ts:14` | As-is | Route-level only. Not a global middleware. |
| Database client factory | `packages/database/src/client.ts:5-11` | Caveat | Lazy; pool size fixed at 10; `prepare: false`; no transactions, no per-request session settings, no RLS context. |
| Env parser | `apps/api/src/env.ts:4-15` | Caveat | Zod strict-ish schema with defaults; unknown keys stripped. Extend with new names and add them to `turbo.json` `globalEnv`. |
| Query provider | `apps/expo/src/providers/queryProvider.tsx:4-14` | Caveat | Retry and stale settings are reusable. No focus or online managers, no persistence, no key factory, no cache clearing. |
| API client provider | `packages/api-client/src/provider.tsx:11-19` | Fix first | No token source. AGENTS.md §5 requires the auth header here. |
| Theme token structure | `packages/theme/src/colors.ts`; `breakpoints.ts` | Fix first | Light and dark key sets match. Fix the focus and border contrast (§5.5). Add the accent set. Consolidate the two spacing APIs. |
| Unistyles registration | `apps/expo/src/theme/unistyles.ts:22`; `babel.config.js:13` | Caveat | Three duplicate `declare module` blocks. A new feature package may need the babel `autoProcess` list extended (per notes 07/08). |
| UI primitives | `packages/ui/src/index.ts:1-7` | Caveat | Usable for forms and basic layout. `Screen` is a `ScrollView`, so it cannot host panes or virtual lists. No `testID`. |
| Root layout providers | `apps/expo/src/app/_layout.tsx:14-31` | Caveat | Provider order and single client creation are reusable. No auth gate. |
| `resolveApiUrl` | `apps/expo/src/lib/apiUrl.ts:3-14` | As-is | Fails visibly outside development when unset. |
| Production identity check | `apps/expo/app.config.ts:37-46`; `__tests__/config/appIdentity.test.ts` | As-is | Fail-closed on placeholder bundle IDs and EAS project ID. |
| Boundary lint | `eslint.config.mjs:37-70` | Caveat | Deep-import rule works. Missing the rules in §5.6. |
| Package generator | `scripts/generate.mjs` | Fix first | Move the test to `__tests__/`, add `testMatch`, lint `src` and `__tests__`, and stop copying the React pin from `apps/expo`. |
| Frozen-install CI setup | `.github/actions/setup/action.yml:18` | Fix first | Reusable once the lockfile matches the manifests (§3.3). |
| Template verification script | `scripts/verifyTemplate.mjs` | Fix first | Inherits the frozen-install failure. |
| Jest and RNTL setup | `apps/expo/jest.setup.ts`; `packages/ui/jest.setup.ts` | As-is | Registers Unistyles with `initialTheme: 'light'`. Presets are `jest-expo` 57.0.6 and RNTL 14.1.0. |
| Route thin-adapter pattern | `apps/expo/src/app/auth.tsx` | As-is | Re-export from a feature package. Matches AGENTS.md §3. |
| Setup and identity scripts | `scripts/initializeTemplate.mjs` | Caveat | Idempotent per notes 07/08. Its output is the template identity still in the repo. |

Not reusable as they stand: the `users` table and `GET /auth` (demo, open), `packages/auth` (demo), the Maestro flow (asserts template text), and the `index` route (placeholder).

## 9. Implications for SellerDesk

Each item states the fact, the decision IDs that address it in `10-architecture-decisions.md`, and that decision's status. The register holds the decisions; this document takes no position.

1. **Lockfile and CI.** Four frozen-install jobs in `ci.yml` plus two in `native-build.yml`; 12 mismatches (§3.3). Register D18 item 1 ("restore green CI") is Decided. Register D20 (toolchain stays pnpm and Node 24) is Needs decision; the lock state does not change that.
2. **Open `/auth` routes.** Both routes are unauthenticated; `GET` returns emails (§5.3). Register D18 item 2 (close `GET/POST /auth`) is Decided. D15 (security boundaries) is Decided.
3. **No tenancy or workspace model.** `users` has no tenant column; no membership or role tables; no RLS (§4.3). D3 (tenancy mapping and identities) is Decided. D18 items 3–5 (Supabase auth, workspace tables, RLS baseline and the `DATABASE_URL` role decision) are Decided, with item 5's role question still open (§7 Q4). D4 (source of truth) is Decided; no SellerDesk store exists yet to apply it.
4. **Client auth headers and cache isolation.** `api-client` injects nothing; CORS allows only `Content-Type` (§5.2). D18 item 6 (api-client auth header, workspace-scoped keys, cache clear on logout and switch) is Decided.
5. **Chatwoot integration.** Absent (§4.7). D1 (Chatwoot CE behind a provider port, projection canonical) is Decided and "confirmed or reversed at Gate G0". D2 (CE-only edition) is Proposed and blocked on legal confirmation. D22 (no core patches by default) is Decided. D12 (channel onboarding) is gated on spikes S5, S6, S11 and S9. D24 (Meta prerequisites) is Decided and starts in week 0.
6. **Ingestion and reconciliation.** No webhook route, raw-body handling or event store exists (§5.2). D5 (ingestion pipeline) and D6 (reconciliation) are Decided.
7. **Realtime.** No Realtime client, no channel, no focus or network wiring (§4.7; §5.4). D7 is Decided.
8. **Unread, Needs Action and tabs.** No read state, no derived flags, and the four-tab UI is not built (§2.4). D8 (unread) and D9 (Needs Action) are Decided; D9 has product-validation items marked ⚑. D10 (tab semantics) is Proposed with product sign-off. Note that AGENTS.md:172 also leaves the All semantics open.
9. **Reply window.** No timestamps or send path exist. The UI requirement for an expired-window state is at AGENTS.md:188. D11 (SellerDesk enforces the 24-hour window) is Decided.
10. **Attachments.** No storage client, bucket or signed-URL code. AGENTS.md §4 requires private storage (line 132). D13 (copy media into private Storage at ingest) is Decided.
11. **Outbound sends.** No outbox table or correlation key (§5.2). D14 (outbox and correlation) is Decided, subject to spike S15.
12. **Customers, identities, tags and notes.** No customers table; `users` is an auth demo (§4.3). D16 (SellerDesk-native customers, identities, tags, notes) is Decided.
13. **Canned responses and templates.** No code. D17 is Proposed.
14. **Foundations.** Items 2–7 of D18 are absent (§5.2), and item 1 depends on the lockfile fix (§3.3). D18 is Decided.
15. **UI stack and package layout.** Unistyles 3.3.0 is installed; AGENTS.md §2 invites respecting it. Tokens lack lavender and fail contrast (§5.5); seven primitives exist; `packages/auth` collides with the planned auth area (X12). D19 (Unistyles; add tokens in `@repo/theme`; add primitives in `@repo/ui`; new `@repo/inbox`) is Decided. Register R4 and R5 cover the package rename and the generator fix.
16. **Runtime and job execution.** Bun appears only in API dev and start scripts; no worker, no Redis, no queue (§3.1). D20 is Needs decision. D20 also states no Redis or BullMQ in the MVP; the repo already has none.
17. **Inbox settings.** No Chatwoot provisioning code exists. D21 (Chatwoot inbox settings pinned at provisioning) is Proposed.
18. **Channel scope.** No channel code exists. D23 (P0 channel feature scope) is Decided.
19. **Meta prerequisites.** No Meta app configuration or code exists in the repo. D24 is Decided.
20. **Gaps no decision ID covers.** These need a home in the plan or a new decision:
   - Expo web output mode, `static` versus `single` for an authenticated app (§7 Q13).
   - Portrait lock with `supportsTablet: true` on iPad (§7 Q12). D19 covers the responsive shell only in general terms.
   - `postgres` 4.2.0 release status (§7 Q5); no decision covers driver versions.
   - Unused `@repo/utils` and two spacing APIs in `@repo/theme` (§7 Q20; §4.4).
   - Template identity and native identifiers (§7 Q7); register R7 assigns this to an FND rename task.
   - Orders, products, billing and settings modules are outside the register's scope. No decision ID covers them. The inbox references them only through Create Order and customer stats (§2.5).
   - "Order draft card" terminology (§2.6).

## Appendix A. Evidence index

| ID | Claim | Evidence | Tag |
|---|---|---|---|
| A1 | Product definition, journey, sources, mockup status | `AGENTS.md:5-15` | V |
| A2 | P0, P1, P2 scope | `AGENTS.md:149-153` | V |
| A3 | Desktop sidebar and mobile navigation | `AGENTS.md:155-163` | V |
| A4 | Four inbox filters and their semantics | `AGENTS.md:171-172` | V |
| A5 | Divider-handle panel, mobile behaviour | `AGENTS.md:174-175` | V |
| A6 | Conversation actions and hygiene | `AGENTS.md:179-180` | V |
| A7 | Customer panel fields and no outstanding balance | `AGENTS.md:181` | V |
| A8 | Notes distinction | `AGENTS.md:182` | V |
| A9 | Composer, planned features, window rules, states | `AGENTS.md:186-189` | V |
| A10 | Chatwoot boundary | `AGENTS.md:191-193` | V |
| A11 | Create Order workflow and sections | `AGENTS.md:199-202` | V |
| A12 | Product sharing and invoices | `AGENTS.md:207, 211` | V |
| A13 | Technology table | `AGENTS.md:19-36` | V |
| A14 | Suggested layout | `AGENTS.md:44-86` | V |
| A15 | Data and security rules | `AGENTS.md:120-133` | V |
| A16 | Client state rules | `AGENTS.md:137-145` | V |
| A17 | Open decisions | `AGENTS.md:234-242` | V |
| A18 | Root and workspace structure | `ls apps`, `ls packages`, root listing | V |
| A19 | API routes; auth constants; repository query | `apps/api/src/app.ts:16-19`; `authRoutes.ts:12-52`; `constants.ts:1,3`; `usersRepository.ts:12-13, 18-19` | V |
| A20 | Env schema | `apps/api/src/env.ts:4-6` | V |
| A21 | Dev and start scripts | `apps/api/package.json:9-10` | V |
| A22 | Database client | `packages/database/src/client.ts:7` | V |
| A23 | Users schema | `packages/database/src/schema/users.ts:4-14` | V |
| A24 | Migration | `packages/database/drizzle/0000_yummy_sabra.sql:1` | V |
| A25 | Drizzle config and database scripts | `packages/database/drizzle.config.ts:8`; `packages/database/package.json:15-16, 19-20, 24` | V |
| A26 | Contracts | `packages/contracts/src/auth.ts:3-31` | V |
| A27 | API client | `packages/api-client/src/client.ts:1,10`; `errors.ts:3,20,28`; `provider.tsx:5,11,15-19`; `package.json:21` | V |
| A28 | Auth demo | `packages/auth/src/constants.ts:1`; `hooks/useUsers.ts:11`; `hooks/useCreateUser.ts:13,21`; `screens/authScreen.tsx:55` | V |
| A29 | UI exports and peer | `packages/ui/src/index.ts:1-7`; `packages/ui/package.json:20-24` | V |
| A30 | Theme colours and breakpoints | `packages/theme/src/colors.ts:2-13, 19-30`; `breakpoints.ts:1-7` | V |
| A31 | Unistyles registration and duplicate declarations | `apps/expo/src/theme/unistyles.ts:4,22`; `babel.config.js:13`; `packages/ui/src/unistyles.d.ts:3`; `packages/auth/src/unistyles.d.ts:3` | V |
| A32 | Root layout | `apps/expo/src/app/_layout.tsx:14-31` | V |
| A33 | Routes; API URL resolution | `apps/expo/src/app/index.tsx:7`; `auth.tsx`; `apps/expo/src/lib/apiUrl.ts:3,14` | V |
| A34 | Query provider | `apps/expo/src/providers/queryProvider.tsx:4-14` | V |
| A35 | App config | `apps/expo/app.config.ts:15-16, 37-46, 60, 63, 67, 79, 95-96` | V |
| A36 | Expo tests; Maestro assertion | `apps/expo/__tests__/` listing; `navigation/linking.test.ts:1`; `apps/expo/.maestro/smoke.yml:5` | V |
| A37 | Root scripts | `package.json:10, 22-23, 40-44, 66-71` | V |
| A38 | Engines | `package.json:5-6` | V |
| A39 | Turbo env list | `turbo.json:4-15` | V |
| A40 | ESLint rules | `eslint.config.mjs:27, 37, 44, 57, 64` | V |
| A41 | CI triggers and jobs | `.github/workflows/ci.yml:4-9, 19, 60, 84, 102, 117, 139` | V |
| A42 | CI frozen installs | `ci.yml:29, 70, 94, 112`; `native-build.yml:42, 67`; `.github/actions/setup/action.yml:18`; `scripts/verifyTemplate.mjs:88` | V |
| A43 | Native build triggers | `.github/workflows/native-build.yml:5-6` | V |
| A44 | Export web in CI | `.github/workflows/ci.yml:55` | V |
| A45 | Generator | `scripts/generate.mjs:17, 228`; `scripts/__tests__/generate.test.mjs:75` | V |
| A46 | Template identity | `.template-initialized.json:2-9` | V |
| A47 | Env example names | `.env.example` | V |
| A48 | Lockfile importers and settings | `pnpm-lock.yaml:1, 3, 115, 169, 230, 267, 358` (specifier lines per §3.3) | V |
| A49 | React package entries; Supabase CLI entries | `pnpm-lock.yaml:5100, 5277, 5640, 11705, 11916, 12314-12317` | V |
| A50 | Lockfile comparison result | `/tmp/sd-audit/lockcheck.mjs` run against HEAD and parents; 116 comparisons, 12 mismatches | V |
| A51 | Merge parents and branch graph | `git rev-parse` on `8114aea^1` (`bdf00a6`) and `8114aea^2` (`5a9afcc`); `git log --graph` | V |
| A52 | Commit-level manifest and lock content | `git archive` of `50e878d`, `6309ef9`, `bdf00a6`, `7302cde`, `5a9afcc`, `8114aea` into `/tmp/sd-audit/snap-<sha>`, compared with `/tmp/sd-audit/lockcheck.mjs`; subjects via `git log -1` | V |
| A53 | Changelog | `CHANGELOG.md:7, 9-14`; `git log -- CHANGELOG.md` shows only `2d21699` | V |
| A54 | README and docs claims | `README.md:8-9, 168`; `docs/working-with-agents.md:81`; `docs/architecture.md:25` | V |
| A55 | Absence sweep | §4.7 search class | V |
| A56 | Platform API absence | `AppState`, `NetInfo`, `focusManager`, `onlineManager`, `useWindowDimensions`, `UnistylesRuntime`, `StyleSheet.create`, `Platform`, `testID`, `FlatList` | V |
| A57 | CORS allowed headers | `apps/api/src/middleware/cors.ts:6-7` | V |
| A58 | Error handler | `apps/api/src/middleware/errorHandler.ts` | V |
| A59 | Contrast ratios | Computed with a `node -e` expression over `colors.ts` values, outside the repo | V (arithmetic) |
| A60 | Branches and working tree | `git branch --list` (no `develop`); `git status --short` (only `?? docs/unified-inbox/`) | V |
| A61 | Auth test helper; no authorisation tests | `apps/api/__tests__/modules/auth/auth.test.ts` (`createMemoryRepository`); rg for `401`, `403`, `unauthori` over API, package and app tests returned no match | V |

## Appendix B. Method and limits

**Read-only.** The repo and Chatwoot were not modified. The only file written is this document. Analysis scripts were placed in `/tmp/sd-audit/` and read `pnpm-lock.yaml` and manifests. Git was used read-only (`git show`, `git archive` into `/tmp`, `git rev-parse`, `git branch`, `git log`, `git status`).

**Not run.** No `pnpm install`, test, lint, typecheck or build. No registry, upstream release or Chatwoot check. Statements about frozen-lockfile behaviour and Bun environment loading are inference [I][NR].

**Not read.** `.env*` (apart from `.env.example` names), `.npmrc`, SSH keys, and credentials. `apps/api/.env` was listed by filename only and not opened. `node_modules`, `.turbo`, `coverage`, `dist`, `.expo` were not read. `docs/unified-inbox/README.md` was not read (placeholder). Chatwoot repository files were not read for this document.

**Notes used.** `tmp/sellerdesk-research/07-sellerdesk-backend.md` and `08-sellerdesk-frontend.md` were used as pointers. Each claim taken from them was spot-checked where cheap. Items not re-read are listed in §4.8. The decision register `docs/unified-inbox/10-architecture-decisions.md` was read for IDs and statuses; it was not modified.

**Corrections to the notes found during this pass.**

- Note 08 says the lock has "no `react@19.2.3` package or snapshot key (count 0)". There are zero `packages:` keys, but the string appears 36 times as peer and snapshot references (§3.3).
- Note 08 §0.1 says `bdf00a6` set manifests to React 19.2.3. The `bdf00a6` diff does not touch React; its parent `6309ef9` already carried 19.2.3 from `50e878d`. The React mismatch appears only in the merge `8114aea`, which combines the branch line's 19.2.3 manifests with the main line's 19.3.1 lock. `bdf00a6` introduced the Expo-patch mismatches (§3.4).
- Note 07 says the `packages/ui` importer matches its manifest (19.3.1). That is true for `react` only. `expo` and `@types/react` mismatch too (§3.3).
- Note 07 gives the root `dev` script as `turbo run dev --filter=@repo/api`. The actual script is `turbo run dev --ui=tui --filter=@repo/api --filter=@repo/expo` (`package.json:10`).
- Note 07 §3.3 places `usersQueryKey`, `useUsers` and `useCreateUser` under `packages/api-client`. They are in `packages/auth/src/` (`constants.ts:1`; `hooks/useUsers.ts:11`; `hooks/useCreateUser.ts:21`). `packages/api-client/src` contains only `client.ts`, `errors.ts`, `index.ts` and `provider.tsx`.
- Note 08 says the CHANGELOG states React is unchanged "from the 19.2 baseline". The changelog does not state a React version; the 19.2 baseline is inferred (§3.4).
- The decision register says four CI jobs run frozen installs. `ci.yml` has four, and `native-build.yml` has two more (§3.3, X20).

**Known gaps.** Not read in full: the Expo base tsconfig, Unistyles babel options, per-package test contents, and the `packages/database` and `packages/theme` barrel exports. The PRD and UI/UX specification were not available.
