# SellerDesk — Agent Instructions

## 1. Purpose and precedence

SellerDesk is a multi-tenant SaaS workspace for small social-commerce businesses, initially Instagram and WhatsApp sellers in India. Its core journey is Conversation → Customer → Order → Invoice → Payment → Fulfilment. Order management is the primary product and the inbox is an input to it; a text AI agent is core. It is a business operations platform, not merely a chat client or an ERP. Current product priorities are in [docs/product-roadmap.md](docs/product-roadmap.md).

Use this file as the repository-level implementation guide. Inspect the actual repository, manifests, lockfile, existing conventions and nearest nested AGENTS.md before editing. The folder layout below is a target architecture, not a claim about files already created. Preserve working code and do not scaffold a second application or replace dependencies merely to match this guide. Explicit newer user decisions override older PRD and mockup details; flag unresolved contradictions rather than silently expanding scope.

Product sources:

- SellerDesk MVP Product Requirements Document v1.0 (provided separately).
- [SellerDesk UI/UX specification and mockups](https://docs.google.com/document/d/1GXaLuXPNiYMpimvG6o7SMs-Obtl5cSFIuO1DId6Kr6o/edit?tab=t.0).
- This file incorporates subsequent decisions: Expo-only frontend, Drizzle, Supabase, Bun/Hono direction, Meta called directly with Chatwoot as a behavioural reference only, four inbox filters, divider-handle customer panel, rounded mobile navigation, no customer-level outstanding balance.

Mockups are visual references, not executable specifications. Their sample customer information, prices and dates are illustrative. Do not treat every visible button as a confirmed supported capability.

## 2. Technology choices

| Layer                    | Direction                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Frontend                 | One Expo / React Native / React Native Web app for web, Android and iOS; Expo Router                                    |
| Language                 | TypeScript, strict mode                                                                                                 |
| Monorepo                 | Turborepo, workspace packages                                                                                           |
| Backend                  | Hono on Bun                                                                                                             |
| Database                 | Supabase-hosted PostgreSQL                                                                                              |
| ORM and migrations       | Drizzle ORM and Drizzle Kit                                                                                             |
| API client               | Hono RPC with type-only server contract imports                                                                         |
| Server state             | TanStack Query (React Query)                                                                                            |
| Auth, storage, real-time | Better Auth for identity and sessions. Supabase Storage and Realtime remain integration options.                        |
| Messaging                | Meta WhatsApp and Instagram APIs via the `metaNative` adapter; Chatwoot is a reference only                             |
| Forms and validation     | React Hook Form and Zod (recommended)                                                                                   |
| Styling and UI           | NativeWind v5 + Tailwind v4 (installed); gluestack-ui v5 for new UI components, via the `gluestack-ui-v5` agent skill   |
| Local state              | React state/context; Zustand only if needed                                                                             |
| Jobs                     | Separate worker when needed; BullMQ + Redis is a proposed option, not a mandatory MVP dependency                        |
| Package manager          | pnpm 10.11.1 with Node 24 for tooling; Bun is the API runtime for `dev` and `start` only. Keep the lockfile             |
| Deployment               | Static or appropriately hosted Expo web build, native Expo builds, independently deployed Hono API; Docker is an option |

Do not introduce Next.js, Express, NestJS, Prisma or a second web frontend without an explicit architecture decision. Bun is the backend runtime, not a replacement for the React Native runtime. Keep a supported Node.js version available for Expo/Metro/EAS tooling; verify actual tool and dependency compatibility. Do not assume all npm packages work identically on Bun. Check installed versions and official documentation when adding integrations.

## 3. Monorepo and boundaries

Suggested layout (adapt to existing names):

```text
sellerdesk/
├── AGENTS.md
├── apps/
│   ├── expo/                     # sole frontend application
│   │   ├── src/app/              # Expo Router route entry points
│   │   ├── assets/
│   │   └── app.config.ts          # or existing Expo config
│   ├── api/                      # Bun + Hono HTTP service
│   │   └── src/
│   │       ├── index.ts
│   │       ├── app.ts             # composable typed routes
│   │       ├── middleware/
│   │       ├── modules/
│   │       │   ├── workspaces/
│   │       │   ├── inbox/
│   │       │   ├── customers/
│   │       │   ├── products/
│   │       │   ├── inventory/
│   │       │   ├── orders/
│   │       │   ├── billing/
│   │       │   └── integrations/
│   │       └── webhooks/
│   └── worker/                   # optional independent job runner
├── packages/
│   ├── inbox/
│   ├── orders/
│   ├── products/                 # includes inventory initially
│   ├── customers/
│   ├── billing/
│   ├── automations/              # P1, not required to scaffold now
│   ├── analytics/                # P1
│   ├── settings/
│   ├── ui/                       # shared cross-platform design system
│   ├── api-client/               # Hono RPC, request helpers
│   ├── contracts/                # shared Zod schemas and DTOs
│   ├── database/                 # server-only Drizzle schema/client/migrations
│   ├── supabase/                 # platform-safe storage/realtime helpers; isolate server code
│   ├── utils/
│   └── config/                   # shared TS/lint configs as needed
├── package.json
└── turbo.json
```

- `apps/` are executable/deployable units. `packages/` are importable libraries or feature modules. A feature package is not a separate Expo app or micro-frontend.
- Use workspace package names such as `@repo/inbox`, `@repo/orders`, `@repo/ui`; each has a clear public entry point and explicit dependencies. Do not import another package's private internals via relative paths.
- Feature packages can contain screens, components, hooks, API adapters and tests. Keep backend business rules in API/domain modules, not client feature packages.
- Expo Router owns routes, authentication gates, workspace context, layout and navigation. Routes should be thin adapters that import feature screens. For example, `apps/expo/src/app/(workspace)/orders/index.tsx` can export the screen from `@repo/orders`.
- Share primitives, types, validation and query helpers; avoid a catch-all shared package. Compose cross-feature workflows (e.g. Inbox launching Create Order) at a route, shell or dedicated workflow layer; prevent circular feature dependencies.
- Keep server-only dependencies, database credentials, Supabase service credentials and Meta access tokens and app secrets out of Expo bundles. Use type-only imports for Hono contract types; export contracts without importing server startup code at runtime.
- Do not require a separate server or build pipeline for every business module. Start as a modular monolith. Split services only for a demonstrated operational need.

Feature package example:

```text
packages/inbox/
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts
│   ├── screens/
│   │   ├── inbox-screen.tsx
│   │   ├── inbox-screen.web.tsx
│   │   └── inbox-screen.native.tsx
│   ├── components/
│   ├── hooks/
│   └── api/
└── __tests__/              # mirrors src/, e.g. __tests__/screens/inbox-screen.test.tsx
```

File and folder naming: use camelCase for source files and folders inside `src/` and `__tests__/` (for example `authScreen.tsx`, `useCreateUser.ts`, `formField/`), mirrored by the matching `*.test.ts(x)` name. Do not use kebab-case or dotted role suffixes such as `auth.service.ts`. Keep names that tools require (`index.ts`, `_layout.tsx`, `+not-found.tsx`, `*.config.*`, `*.d.ts`); workspace package directories and `@repo/*` names stay kebab-case.

Follow these file-placement rules strictly:

- Put constants in `constants.ts`, reusable helpers in `utils.ts`, and shared types in `types.ts` at the narrowest folder that owns them. Keep admin-only items in the admin folder and auth-request-only items in the auth `requests/` folder.
- Move an item to the nearest common parent only when more than one child scope uses it. Use app-level files for genuinely app-wide items.
- Use `UPPER_SNAKE_CASE` for constants and concise names when the folder supplies the context, such as `ERROR_CODES` in `admin/constants.ts`. Keep component props and framework-required declarations beside their owners.
- Give functions, variables, parameters, and types meaningful names that describe their purpose in context. Name functions for the work they perform and callbacks for the role they serve, such as `validateAndHandleAuthRequest` and `authHandler`.
- Add a brief one- or two-line comment to each function you add or change. State its purpose in plain language.
- Keep route-specific decisions in the route handler. Shared helpers can handle validation, response creation and forwarding. Review file placement and naming before marking work complete.

Tests live in a single `__tests__/` folder at the root of each app or package (next to `package.json`), mirroring the `src/` structure, never inside `src/`. Name files `*.test.ts` or `*.test.tsx`; shared test helpers go in `__tests__/utils/` and are not matched as tests. Jest is configured to run only `__tests__/**/*.test.{ts,tsx}`. In `apps/expo`, keep tests out of `src/app` because Expo Router treats every file there as a route.

Use a shared implementation when feasible; platform-specific files only when layout or APIs differ. If using platform-specific route files within the Expo Router directory, follow the installed router version's rules, including a default route where required. Prefer platform-specific screen files outside the route directory. Ensure package exports resolve with Metro and web bundling. Do not assume a desktop `.web.tsx` layout is usable at narrow browser widths.

## 4. API, data and security

- Use Hono for authorized business APIs; Drizzle for database queries and migrations. Do not make the client write commerce tables directly simply because Supabase exposes a data API.
- Supabase client access for Storage and Realtime is allowed where appropriate and protected by policies. Validate Better Auth sessions on the server and resolve workspace membership/permissions independently of client-supplied workspace IDs.
- Define shared domain enums once in `@repo/contracts` and reuse them in Zod schemas, Drizzle enums and defaults, API authorization, and client role checks. `UserRole` is the platform account role. Workspace authorization comes from membership in the requested workspace.
- At auth request boundaries, pass only allowlisted values parsed by Zod. Keep role, email verification state, generated usernames, and timestamps server-owned. Resolve the current role from a validated session for privileged APIs and use client role checks for navigation.
- Every tenant-owned entity and business query must be workspace-scoped. Cross-workspace access must fail. Use foreign keys, uniqueness constraints and indexes reflecting tenancy. If a direct Postgres connection or privileged role bypasses RLS, explicitly enforce authorization in server queries; do not assume Supabase RLS automatically protects Drizzle. Use RLS and private Realtime/Storage policies for client-exposed resources.
- Model users, workspaces, memberships/roles, connected channels, customers and channel identities, conversations/message references or projections, tags, notes, products/variants/categories, stock adjustments, orders/items, invoices, payments/refunds and integration events as needed. These are conceptual entities, not prescribed table names or a complete schema.
- Keep channel identities distinct. Match customers across channels only on reliable identifiers or explicit linking; never merge by display name alone.
- Store money in integer minor units (e.g. paise) or exact decimal types; use explicit rounding and currency. Server computes canonical totals. Snapshot order item names, prices, discounts and tax details so catalog changes do not rewrite history.
- Use transactions for order confirmation and stock changes; guard concurrent stock updates and duplicate deductions. Restore stock for applicable cancellations exactly once. Record stock adjustment history. Prevent accidental overselling according to agreed inventory policy.
- Generate unique workspace-scoped order/invoice numbers. Preserve payment and refund history. Do not mark a payment received merely because an invoice or payment link was shared.
- Validate request inputs with Zod; use consistent typed errors and appropriate HTTP status codes. Paginate lists; use stable cursor pagination for messages when suitable. Avoid exposing sensitive data or internal exceptions.
- Make webhook ingestion and retried mutations idempotent. Verify webhook authenticity using the provider's supported mechanism, persist/deduplicate events, handle out-of-order delivery, retry transient failures and respect rate limits. Avoid logging message content, personal information or secrets unnecessarily.
- Use private storage and scoped signed URLs for invoices and customer attachments. Validate upload size and content type. Never commit `.env` files or production credentials; provide `.env.example` with names/placeholders only.
- Migrations must be reviewed and reproducible. Never reset a shared database, run destructive migrations, or deploy production changes without explicit approval.

## 5. Client state and real-time

Hono RPC provides typed transport; TanStack Query handles fetching, caching, mutations, pagination, refetch and invalidation. Drizzle is not a frontend state library.

- Use one appropriately scoped QueryClient per app session. Include workspace, entity identifiers and filters in query keys (e.g. `['orders', workspaceId, filters]`). Clear or isolate cached data on logout/workspace changes.
- Centralize auth headers and API errors in `@repo/api-client`. Send the Better Auth session cookie when making authorized requests. Use browser-managed cookies on web and SecureStore on native. Use public API URL configuration only on the client.
- Throw meaningful errors for non-success API responses; do not cache errors as successful data. Use query/mutation hooks instead of ad hoc fetch effects in screens.
- Configure native focus and connectivity handling with React Native AppState and an appropriate network-status integration. Use intentional stale times and bounded retry policies; avoid automatically retrying non-idempotent mutations.
- Realtime can deliver workspace-authorized events after Meta webhook processing and database updates. Update targeted query caches or invalidate affected keys; deduplicate messages and recover missed events on reconnect. Realtime is not a replacement for fetching initial history.
- Optimistically update low-risk actions with rollback. For message sending, show pending/sent/failed states and deduplicate retries; for payments and order creation, wait for authoritative server confirmation.
- Do not use Zustand as a duplicate copy of server data. Keep drafts, modal state, filters and panel preferences local or in small dedicated state stores.

## 6. Product scope and navigation

P0 launch: workspace/auth setup; order management as the primary product (manual and chat-linked orders, customers, catalog, variants, stock reservation, edits and cancellation, payment ledger with partial, advance, COD and manual evidence, packing, tracking, returns, RTO and explicit restock, with independent order, payment, fulfilment and return states); minimum reliable Instagram and WhatsApp connect, receive and reply, with the unified inbox as an input to orders; customers and tags; invoices/PDF; business settings including INR and basic GST configuration; and a text AI agent (provider-independent local and hosted adapters, isolated per-seller business context, seller copilot, opt-in automatic customer replies, live stock and price, order creation only from a validated, customer-confirmed payload, safe handoff and audit, never reporting an order as confirmed or paid unless the server records it). See [docs/product-roadmap.md](docs/product-roadmap.md). Billing is seller-to-customer billing, distinct from SellerDesk subscription billing.

P1: basic automations and reminders, team assignment/private notes per PRD prioritization, advanced inbox filters, low-stock alerts, dashboards/reports, UPI links and further segmentation. Some P1 interactions are already shown in UI designs and may be implemented early; do not interpret mockups as a change to launch priority. The PRD also includes basic metrics in launch readiness, so confirm the minimum dashboard scope before implementing analytics.

Later: voice and audio agent features, and advanced external, Muse, MCP and integration features.

P2 / out of scope: visual automation builder, mass campaigns, marketplace synchronization, full accounting/GST filing, warehouse/multi-location inventory, advanced shipping/accounting integrations. Razorpay integration is future work; initial payment recording is manual. Customer-level outstanding balance is explicitly excluded; order/invoice-level remaining amounts and partial payments are retained.

Recommended desktop main sidebar:

- Workspace selector at top.
- One flat list, as in the Figma (D-66): Overview, Unified Inbox, Orders, Products & Inventory, Customers, Invoices & Payments, Automations, Reports & Analytics, Settings. A module whose screen is not built stays visible and shows a 'coming soon' message when selected.
- Global header: SellerDesk lockup, notifications, account control, theme toggle. Help & Support when available.
- Keep the sidebar collapsible; remove permanent marketing/promotional cards. No redundant top-level items for categories, inventory, shipping, returns, tags, templates, integrations or individual channels. Put those in their owning module or Settings. Unread badge is meaningful; avoid fake counts.

Mobile: rounded floating bottom navigation with Inbox, Orders, Products, Customers and More. More exposes Overview, Invoices & Payments, Automations, Reports & Analytics, Settings and support as implemented. No greeting/promotional banner in Inbox. Web and mobile must have equivalent business capabilities, not necessarily identical layouts.

Settings should group business profile, channels/integrations, team/roles, invoice/tax/currency, payment methods, inbox preferences, business hours, notifications and personal account. Subscription controls are a proposed later addition. Do not expose unfinished routes as functional.

## 7. Unified Inbox specification

### Layout and filters

- Desktop baseline: left app navigation, conversation list, central chat and right customer-details panel. Preserve the selected white/lavender-purple design language.
- Only four main inbox filters: **All, Unread, Needs Action, Resolved**. Do not add Open, Pending, Mine or Snoozed as extra main tabs. Channel, assignee/team, labels, priority and dates may be secondary filters where supported. Unread is independent of conversation status. Needs Action is a SellerDesk-defined flag/view; it is derived in the conversation projection (customer spoke last plus a manual flag, `docs/unified-inbox/02` §2.5), is not a provider status, and must be tested, not guessed. Define whether All includes resolved/snoozed before release.
- Search conversations and show channel badge, customer name/avatar, last message, time and unread count. Preserve filters and conversation selection appropriately. Support no-selected-conversation, empty and no-results states.
- Right panel: selected divider-handle design. Open: full customer panel with single right-facing collapse chevron on divider. Closed: panel entirely hidden, chat expands, single left-facing reopen chevron on right edge. No collapsed icon rail, duplicate icons or extra unrelated controls. Keep header, chat actions, composer, draft and selected conversation unchanged. Provide accessible names, focus and keyboard interaction.
- On mobile, use the approved rounded navigation and lavender background; tap customer header/details control to open a full-screen profile or suitable sheet. Chat screen is focused and should not waste space on desktop-style permanent columns.

### Conversation and customer actions

- Resolve/reopen, mark unread, flag Needs Action, assign/unassign, team selection, add/remove tags, internal notes, priority and snooze where applicable. Mute/block and bulk operations are proposed interactions; confirm support and semantics before exposing them. Block is channel/capability dependent and may need confirmation.
- Keep conversation status and customer tags distinct. Do not duplicate actions across multiple unexplained icons. A more menu contains only usable actions; primary actions are visible.
- Customer panel: name/avatar, channel/username, phone, email, address when known, customer since date, total orders and total spent, tags, recent orders (number, status, date, amount), notes with timestamps, assignment and link to full profile/history. Allow edit, add/remove tags, view all orders and manage notes where authorized. Hide missing optional fields or show a clear not-provided state; no customer outstanding-balance metric.
- Customer notes belong to the customer profile. Conversation private notes belong to a thread and are never transmitted to the customer. Make the distinction visible.

### Messaging

- Reply composer, private/internal note mode, canned/quick replies, approved WhatsApp templates, emoji and attachments. Product sharing and Create Order are SellerDesk commerce actions. Use appropriate channel message formats.
- Planned interaction designs: search within chat, reply to a specific message, message context menu, image preview/download, file preview/remove, voice recording/preview/cancel/send, failed-send retry. Expose only supported channel features. No fake presence, calling or read receipts. Show delivery state only from reliable provider data.
- Enforce Meta messaging-window and template rules server-side. Show an expired-window state with an approved-template action when available; distinguish approved WhatsApp templates from plain canned replies. Do not promise native product cards or PDF attachments on every channel; support compatible links/text/media where permitted.
- Loading skeleton, empty inbox, no results, disconnected Instagram/WhatsApp with reconnect, network error/retry, permission error, attachment/upload failure and template/send failure must have explicit UI states. Preserve drafts on recoverable errors.

### Meta messaging boundary

SellerDesk calls Meta directly (WhatsApp Cloud API and Instagram messaging) from the API, only through the `integrations/metaNative` adapter behind the `InboxProvider` port. SellerDesk owns conversations, messages, contacts and commerce records. Chatwoot is a behavioural reference only: no Chatwoot code, service or database is used. Map workspace and channel identifiers securely, retain provider IDs, verify webhook signatures, keep ingestion idempotent, and enforce Meta messaging-window and template rules server-side. Verify the Graph API version, permissions and Instagram/WhatsApp capabilities before building actions. Inbox behaviour is specified in `docs/unified-inbox/`.

## 8. Commerce workflows

### Orders

- Create orders from Inbox, Orders or Customer details using the same shared workflow; prefill customer and link originating conversation where available. Support manual order creation without a conversation.
- Preferred next design direction (pending final visual approval): large centered desktop Create Order modal, full-screen mobile equivalent, three vertically stacked collapsible sections expanded by default. Older horizontal multi-column design is superseded; drawer variations remain alternatives. Do not treat the proposed modal as a finalized screenshot.
- Sections: Customer Details (contact and shipping address); Products & Items (catalog search, variant selection, quantity, unit price, remove item); Payment & Order Summary (discount, shipping, tax, payment/delivery details, notes, total). Product selection should be a step within the same modal, not nested modals. Sticky header/footer, scrollable body, Cancel, Save as Draft where draft support is implemented, Review Order, then Confirm. Preserve draft or ask before discarding unsaved changes. Show creation success and link to created order/invoice from chat. Do not send an order confirmation automatically unless configured.
- Statuses: New, Confirmed, Processing, Shipped, Delivered, Cancelled, Returned. Define allowed transitions and inventory consequences before implementation. Separate order status from payment status. Track order history, customer, products, totals, dates, notes, shipping and linked invoice/payment records.

### Products and inventory

- Catalog: name, description, images, SKU, category, sale/purchase price, variants such as size/color, archive and availability. Inventory: quantity, adjustment history and explicit stock handling at confirmation/cancellation; low-stock alerts are P1. Validate variant/stock availability when creating an order.
- Product sharing from chat: search, select product/variant, preview/remove before send. Sharing does not create an order or reserve/deduct stock. Channel-native presentation depends on supported capabilities.

### Billing and payments

- Generate invoices from orders or manually as scoped; unique numbers, business/customer details, items, quantity, prices, discount, shipping, tax, totals, dates and notes. Preview, PDF download and channel-compatible share; track invoice history. Use server-side invoice generation and private storage as appropriate. No full GST accounting or filing.
- Payment statuses: Unpaid, Partially Paid, Paid, Refunded. Manual methods include UPI, cash, bank transfer and custom methods. Record amount, method, optional reference, time and actor; retain payment/refund records. Calculate order/invoice remaining balance accurately. Handle overpayment policy explicitly rather than silently accepting it. Customer-level outstanding balance is excluded.
- Show confirmation and failure states for creation, sharing and recording. Do not claim payment gateway integration exists; Razorpay is future work.

## 9. UI implementation standards

- Use the approved designs as references: light white surfaces, soft lavender/purple accents, restrained borders/shadows, consistent typography, spacing, rounded cards and meaningful channel/status indicators. Do not invent a final design token palette from mockup pixels; define shared tokens and validate against the reference. Support responsive desktop, narrow web and native layouts.
- Use cross-platform primitives and reusable components for buttons, inputs, cards, badges, tabs, modals, popovers, forms and lists. Avoid DOM-only components in native code; isolate platform-specific dependencies. Do not import web-only shadcn components directly into native screens.
- **gluestack-ui v5 (decided 2026-12-05, D-63).** New UI components come from gluestack-ui v5, which is copied into the repo, not installed as a runtime dependency. Before writing or reviewing any UI, read the project skill at `.agents/skills/gluestack-ui-v5/SKILL.md` and its sub-skills when available. In a fresh checkout without the skill, follow this section and the [project skill guidance](docs/working-with-agents.md#project-skills). In either case, check the component's page at `https://gluestack.io/ui/docs/components/<name>/` before using it. Follow the skill's rules: gluestack components over raw React Native primitives; component props before `className`; `className` before inline styles; semantic tokens only (no palette classes such as `red-500`, no `gray-*`, `neutral-*` or `typography-*`, no hex or arbitrary values); the spacing scale; compound sub-components; dark mode through token values. The styling engine stays NativeWind v5 on Tailwind v4 (not UniWind).
- **Where gluestack code lives.** Copied components live in `packages/ui`, the single shared design system, not in `apps/expo/src/components/ui`. After `npx gluestack-ui@latest add <name>` (the user runs it; agents cannot install packages), port the result to this repo's conventions before use: camelCase file and folder names, relative imports inside the package (the `@/` alias is banned in `packages/**`), constants in `constants.ts`, a one- or two-line comment on each function, tests in `__tests__/`, and a public export from the package entry point. Do not run `gluestack-ui init` in `apps/expo` without a decision: its provider and theme files would compete with `ThemeModeProvider` and the theme tokens.
- **Tokens (migrated 2026-12-05).** The theme tokens carry the Figma/gluestack names: `background`, `card`, `muted`, `accent`, `foreground`, `muted-foreground`, `border`, `input`, `primary`, `primary-foreground`, `destructive` (+ `-subtle`), `success`, `warning`, `info` (+ `-subtle`), `ring`, `overlay`, `channel-instagram`, `channel-whatsapp`, and the `secondary`, `secondary-foreground`, `white`, `text-white` aliases, as CSS variables in `packages/theme/theme.css` and camelCase keys in `packages/theme/src/colors.ts`. Only the names changed; every value is as before. Mind the renamed roles: `muted` is now a surface (the old muted text is `muted-foreground`), `accent` is the selected surface (the old accent action colour is `primary`), and `card` is the old `surface`. `canvas` and `primary-edge` have no Figma counterpart and are kept until their uses are mapped. The `compat/*` Figma variables are not in code yet. Do not invent values. See `docs/unified-inbox/09-pr-roadmap.md` D-63 for the old-to-new map.
- **Existing primitives.** The hand-written `packages/ui` primitives (Button, Text, TextInput, Card and the rest) stay as they are until a dedicated migration PR moves them to gluestack. New components that `packages/ui` lacks (for example Select, Modal, BottomSheet, Menu, Toast, Avatar, Badge, Skeleton, Accordion) are built from gluestack in the meantime. Do not mix the two styles inside one component.
- Design for keyboard and touch, focus visibility, accessibility labels, readable contrast, safe areas, keyboard avoidance and appropriate touch targets. Modal focus/escape/back behavior and scroll must work on the relevant platform. Avoid unnecessary overlays and duplicate buttons.
- Real data, loading/error/empty states and permissions must drive the UI. Never hardcode fake conversations, unread counts, customer identities or order values in production; fixtures belong in tests or explicit demo mode.
- Use skeletons for loading, clear inline validation, recoverable errors and confirmation for destructive actions. Preserve unsaved drafts. Test the selected customer panel toggle and modal workflow across screen sizes.
- Feature parity means equivalent supported capabilities on web and native, not identical placement. Do not add platform-specific functionality without documenting why parity is impossible or intentionally deferred.

## 10. Working agreements for coding agents

1. Read relevant package manifests, routes, public exports, schema, migrations, existing design tokens and tests before writing code. Check official docs for version-sensitive APIs. Do not assume the repository is empty or install packages unprompted when existing solutions suffice.
2. Keep changes scoped to the requested task. Do not redesign unrelated screens, change architecture, introduce new infrastructure, or implement future-scope features without a clear requirement. Ask for a decision when a product/security ambiguity materially changes behavior; otherwise document reasonable assumptions.
3. Prefer simple, typed, composable functions and explicit dependencies. Follow established project conventions. Avoid `any`, broad type assertions, duplicate types, circular imports and leaking server dependencies into client builds. Infer types from schemas and RPC contracts where practical; validate at trust boundaries.
4. Add or update tests for business rules, API authorization, tenancy, idempotency, order totals, stock adjustments, payment status, query keys and critical interactions. Include both successful and failing paths. Mock external providers for automated tests; never use real customer accounts or payment credentials in test fixtures.
5. Run the repository's actual lint, typecheck, test and relevant build commands (inspect package scripts first). Use workspace filtering to limit work when appropriate. Validate changes on web and native when UI is touched; report platforms not tested. Do not claim a check passed if it was not run. Do not fabricate commands that are not defined.
6. Keep `.env.example`, configuration docs, contracts and migrations synchronized with implementation. Update this guide only when architecture or product decisions change; record rationale. Never put secrets in documentation or commit them. Do not perform destructive database or deployment operations without explicit approval.
7. In the completion report, summarize files changed, implementation behavior, tests actually run, remaining limitations and any product decisions requiring confirmation.

## 11. Decisions still to validate

- Exact existing repository structure, package manager, Expo SDK and dependency versions; no code repository was inspected when this guide was drafted.
- Supabase project setup, authentication flows, workspace invitation/role model, RLS policies and secure Realtime event strategy.
- Meta app review and Business Verification timeline, provider capability matrix, customer identity linking and the public HTTPS URL for webhooks (see `docs/unified-inbox/`).
- Final Create Order modal visual design, stock reservation/confirmation rules, cancellation/return/refund rules, invoice numbering/GST policy, minimum dashboard launch scope and exact team collaboration priority.
- gluestack-ui v5 pins and compatibility (the skill names `react-native-css@^3.0.4` and `lightningcss` 1.30.1, while the repo has 4.0.0-rc.1 and 1.27.0; verify on web and native before running `gluestack-ui add`), the final token set, the migration PR for the existing primitives, deployment targets and compatibility tests for Bun dependencies (especially invoice/PDF, workers and monitoring). Redis/BullMQ and a separate worker should be introduced only if needed.

Treat these as open implementation decisions, not authorization to invent requirements. Build the smallest coherent end-to-end product flow first.
