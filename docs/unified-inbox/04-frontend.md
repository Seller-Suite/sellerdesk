# Frontend specification: native Unified Inbox (Expo)

> Status: PLAN. Nothing implemented; no install, build or test run. Repo basis: `/Users/p0m072g/Documents/sellerdesk` at `fca4040` (branch `codex/sellerdesk-auth`, checked 2026-12-03). Backend contracts (data model, send gate, Needs Action, realtime wire format) are in 02-database-and-semantics and 03-meta-integration; everything the frontend needs is restated here.
> Tags: [V] verified in repo or installed package. [D] decided (§0, §11). [P] proposal, needs owner sign-off. [SP] spike, IDs SP-07 and SP-08 only. [VER] verify against upstream docs or installed version before use. TA-nn are local test-case IDs defined in §9; M-nn are native Maestro flows in §9; R-nn are risks in §10; Q-FE-n are open questions in §12.

## 0. Precedence, baseline, decisions

**Precedence (higher wins):** (1) the decisions in §11 (native build, Better Auth cookies, polling in P0, one conversation per contact per channel, API prefix and error envelope); (2) the backend contracts in 02-database-and-semantics and 03-meta-integration; (3) AGENTS.md, which applies to every row; (4) the tables in this file; (5) mockup notes (§13), for visuals only. Chatwoot's channel provisioning states and routes are not used by the native app.

**Oracle reuse.** Chatwoot's inbox is the behavioural reference only [D]. Accepted: open at first unread, otherwise at the bottom; older pages keep scroll position; pending then sent or failed; private-note styling; draft per conversation; pasted files validated. Modified: 60 s grouping gap; channel-policy ticks; retry for a failed send while the reply window is open; server-computed counts. Rejected: client-side tab filtering, 12 sort options, typing indicator, reply-to (P1), Alt-key shortcuts, bot banners, mute. Not copied: send failures shown in the UI with no retry, swallowed send errors, and a WhatsApp "sent" spinner without a provider message id.

**Baseline [V]**

| Area | State | Where |
|---|---|---|
| Routes and session | `index`, `admin`, `auth`, `reset-password`, `+not-found`, `+html`. The session gate exists: `authClient.useSession()` drives `Stack.Protected` on `emailVerified` and on role (`admin`). No `(workspace)` group, no workspace context, no inbox | `apps/expo/src/app/_layout.tsx:19-76`; `apps/expo/src/app/` |
| Auth | Better Auth 1.7.29 (`better-auth`, `@better-auth/expo`); `expoClient` with SecureStore; API at `/api/auth`. Web sends `credentials: include`. Native sets a `Cookie` header from `authClient.getCookie()` inside the fetch wrapper in the root layout, not in `@repo/api-client` (the gap a foundation task closes, §11 DEC-B). No Supabase Auth; no `@supabase/supabase-js` in any manifest (the API lists only the Supabase CLI as a devDependency) | `apps/expo/src/lib/authClient.ts`; `apps/expo/src/app/_layout.tsx` (fetch wrapper); `apps/api/src/modules/auth/constants.ts` |
| HTTP and query | `createApiClient(baseUrl, { fetch })` only. `toApiError` reads `{ error: { code, message } }`, but some auth errors are still flat `{ code, message }` (unified by a foundation task, §11 DEC-F). Global `retry: 1` for queries, `mutations: { retry: false }`, `staleTime` 30 s | `packages/api-client/src/*.ts`; `apps/expo/src/providers/queryProvider.tsx:7-8` |
| Packages | `api-client`, `auth` (users demo), `contracts` (auth, `UserRole`, error schema; no workspace or inbox DTOs), `database`, `theme`, `ui`, `utils`. No `inbox`, `orders`, `customers` | `packages/` |
| UI primitives | 7: Button, Card, FormField, Pressable, Screen (a ScrollView), Text, TextInput | `packages/ui/src/index.ts` |
| Theme | 12 colour keys, same in light and dark; `primary` `#4F46E5`; `focus` `#818CF8`; spacing `none`-`xxl`; radius `none`-`full`; typography `display`-`caption`; breakpoints `xs`-`xl` registered, unused | `packages/theme/src/*.ts` |
| Unistyles 3.3.0 | Exports `StyleSheet` (`create`, `configure`), `useUnistyles` (`{ theme, rt }`), `mq`, `Display`, `Hide`, `ScopedTheme`, `UnistylesRuntime`. No `createStyleSheet`. `rt.breakpoint` optional. Config has `nativeBreakpointsMode`. Babel plugin processes `@repo/ui` only | `react-native-unistyles/lib/typescript/src/`; `apps/expo/babel.config.js:4-5` |
| Versions | expo ~57.0.34; expo-router ~57.0.32; RN 0.86.3; React 19.2.3; react-native-web ~0.21.4; @tanstack/react-query 5.108.4 (re-exports `focusManager`, `onlineManager`; `maxPages` option typed); jest-expo 57.0.6; RNTL 14.1.0 | `apps/expo/package.json` |
| Installed, usable | reanimated 4.5.1; gesture-handler ~2.32; safe-area-context ~5.7; screens 4.26.2; expo-linking; expo-web-browser ~57.0.3 (auth sessions); expo-secure-store ~57.0.4 (auth only, not drafts) | `apps/expo/package.json` |
| Not installed | flash-list, expo-image, expo-network, netinfo, AsyncStorage, expo-image-picker, expo-document-picker, expo-audio, expo-clipboard, expo-crypto, expo-haptics, @expo/vector-icons, react-native-svg, lucide, zustand, date-fns. `apps/expo` cannot import `react-hook-form` or `@tanstack/query-core` directly (pnpm strict) | `apps/expo/node_modules` |
| Config and tests | `scheme` template value `expo-turbo-starter` (env `APP_SCHEME`); portrait lock; `supportsTablet`; `web.output: static`. Jest: apps/expo uses `jest-expo` with `react-native-unistyles/mocks` (an export) and `__tests__/**`; packages/ui uses `testEnvironment: node`, coverage 70 branches, 90 others | `app.config.ts:16-17, 60-97`; `jest.config.cjs` files |
| Lint and E2E | `packages/**` cannot deep-import `@repo/*/*` or `apps/**`. `.maestro/smoke.yml` asserts "Hello, world" (stale; replaced by §9) | `eslint.config.mjs`; `apps/expo/.maestro/smoke.yml` |

**Frontend decisions**

| ID | Decision | Status |
|---|---|---|
| FE-D1 | Master-detail by route layout: Stack in stack mode; list plus `<Slot />` in split modes | [D] |
| FE-D2 | Modes from theme breakpoints: `stack` below md; `split` md to lg; `splitDocked` xl and up. Thresholds are Q-FE-1 | [D] |
| FE-D3 | Mobile profile is an in-screen full-screen `Modal`; no profile route | [D] |
| FE-D4 | Primitives use `useUnistyles()` with inline style arrays. `StyleSheet.create` only where `mq` is needed | [P] |
| FE-D5 | Send failures split at the outbox boundary (§5.4) | [D] |
| FE-D6 | Drafts and panel preference in a small store over a storage adapter (`useSyncExternalStore`); no Zustand | [D] |
| FE-D7 | `FlatList` first; FlashList only if SP-08 list tests fail | [D] |
| FE-D8 | Copy in a typed strings module; no i18n library yet (Q-FE-7) | [D] |
| FE-D9 | In-flight sends in a client store keyed by workspace and conversation; server outbox rows merged by `clientMessageId`; not in the timeline cache | [P] reason §5.4 |
| FE-D10 | Composer clears on tap (text moves into the pending bubble); restored on pre-outbox errors | [P] sign-off Q-FE-11 |
| FE-D11 | `@repo/inbox` is auth-agnostic: reads `useApiClient()`, never handles cookies, tokens or identity. Realtime enters through an injected `InboxRealtimeSource`; P0 uses refetch and polling only (§5.6) | [D] |

## 1. Routes and package layout

**Route files (`apps/expo/src/app/`)**

| File | Status | Renders |
|---|---|---|
| `(workspace)/_layout.tsx` | New; foundation task | Workspace context and shell (permissions list from `GET /api/workspaces`); sits under the root `Stack.Protected` |
| `(workspace)/inbox/_layout.tsx` | New | `InboxLayoutSkeleton` while mode is `pending`; `Stack` (`headerShown: false`) in stack mode; `InboxSplitLayout` with list and `<Slot/>` in split modes |
| `(workspace)/inbox/index.tsx` | New | stack: `InboxListScreen`; split: `NoConversationSelected` |
| `(workspace)/inbox/[conversationId].tsx` | New | `ConversationThreadScreen` with callbacks |
| `connect/whatsapp.tsx` | New, outside `(workspace)` | `WhatsAppEmbeddedSignupScreen` (web route; native uses an `expo-web-browser` auth session) [D] |
| `workspace/create.tsx` | New, outside `(workspace)` | `CreateWorkspaceScreen`: name and timezone; shown when the signed-in user has no workspace (first run) and from the workspace switcher |
| `workspace/invite/[token].tsx` | New, outside `(workspace)` | `AcceptInvitationScreen`: reads the token, calls accept, then opens the workspace; `invitation_invalid` shows one neutral message; a signed-out user is sent to sign-in and returned here |
| `(workspace)/settings/members.tsx` | New | `MembersScreen`: member list for everyone; role change, removal, pending invitations and the invite form only for callers with `members.manage` / `members.invite`, offering only the roles the caller may assign (`08` §1.2; owner, admin, moderator, agent); others see a read-only list and "Leave workspace" |
| `(workspace)/settings/plan.tsx` | New | `PlanScreen`: current plan, each entitlement with usage and limit, over-limit banner, no upgrade action in P0 (Q-40) (no payment in P0; `07` §7) |
| `admin/plans`, `admin/accounts` | New, under the existing `admin` route | Platform-admin screens for plans, account lookup, assign plan, overrides (`07` §7; task `ENT-06`) |
| Instagram connect return | Undecided (Q-FE-14) | Depends on the native return path and app scheme. Do not create the file yet |

Root `_layout.tsx` gains the `(workspace)` group. Root defaults to `headerLargeTitle: true`, so inbox screens set their own header. Adapters import only `@repo/inbox` exports and `@repo/contracts` types, build callbacks, and hold no other logic.

**`@repo/inbox` tree** (camelCase inside `src/` and `__tests__/`; package directory kebab-case)

```text
packages/inbox/   package.json (exports "." -> ./src/index.ts) · jest.config.cjs · jest.setup.ts · __tests__/ (mirrors src/)
src/
  index.ts        public API only
  constants.ts    query keys, limits, durations, pane widths, inboxStrings
  types.ts        InboxLayoutMode, InboxTab, InboxCommerceCallbacks
  screens/        inboxListScreen, conversationThreadScreen, inboxSplitLayout, noConversationSelected, inboxLayoutSkeleton, whatsAppEmbeddedSignupScreen
  components/     shell/ list/ thread/ (bubbles/) composer/ customer/ states/
  hooks/          one hook per file (§5.2)
  api/            inboxApi, inboxErrors, inboxKeys
  send/           pendingSendStore, sendClassification, clientMessageId
  drafts/         draftStore, storageAdapter
  realtime/       inboxRealtimeSource (interface; P0), inboxRealtimeEvents and useInboxRealtime (Phase 2)
  format/         conversationTime, money, messageGrouping, previewLabel
  attachments/    fileRules (mirror of server policy)
```

- Public API: the screens, `InboxRealtimeProvider`, `inboxLayoutModeFor`, and types `InboxCommerceCallbacks`, `CreateOrderFromConversation`, `InboxLayoutMode`. In P0 `InboxRealtimeProvider` mounts the refresh behaviour of §5.6 and accepts an optional `InboxRealtimeSource`; Phase 2 supplies the push source without changing screens.
- May import `@repo/ui`, `@repo/theme`, `@repo/contracts`, `@repo/api-client`, `@repo/utils`. Must not import `@repo/orders`, `@repo/customers`, `@repo/api`, `@repo/database`, `apps/expo`. Add `no-restricted-imports` for these in the foundation task [P].
- `inboxLayoutModeFor(breakpoint)`: undefined gives `pending` (no navigator mounts); `xl` gives `splitDocked`; `md` or `lg` gives `split`; `xs` or `sm` gives `stack`.

## 2. Component inventory

**New `@repo/ui` primitives (18)**

| Primitive | Props (sketch) | Notes |
|---|---|---|
| `Avatar` | `name`, `imageUrl?`, `size` | Initials fallback; no presence prop (AGENTS §7) |
| `ChannelBadge` | `type`, `size?` | Glyph; name carried by parent label |
| `Badge` | `count`, `max` 99, `tone?` | "99+" above 99; nothing at 0 |
| `Chip` | `label`, `onRemove?`, `removeLabel?` | Tags, active filters |
| `Segmented` | `items: {key,label,count?}[]`, `value`, `onChange`, `accessibilityLabel` | `tablist`; roving focus on web (SP-08) |
| `SearchInput` | `value`, `onChangeText`, `onClear?`, `placeholder`, `accessibilityLabel` | Labelled clear |
| `IconButton` | `icon`, `label` (required), `onPress`, `variant?`, `size?` | 44 pt hit area |
| `Menu` | `open`, `items`, `onClose` | P0: bottom-sheet list on all platforms; web popover deferred |
| `Modal` | `visible`, `title`, `onClose`, `children`, `footer?` | Focus in and back; Escape (web); Android back |
| `BottomSheet` | `visible`, `onClose`, `children` | RN `Modal` plus `Animated`; no `@gorhom` |
| `Skeleton`, `SkeletonRow` | `width`, `height`, `radius?` | Reduced-motion aware |
| `EmptyState` | `title`, `description?`, `action?` | |
| `Banner` | `tone` info/warning/danger/success, `title?`, `message`, `action?`, `role?` | `role="alert"` on change only |
| `Toast`, `ToastProvider` | `message`, `tone`, `onDismiss` | Mounted in shell |
| `DividerHandle` | `expanded`, `side` divider/edge, `onToggle`, `expandedLabel`, `collapsedLabel` | §4 |
| `ListRow` | `leading?`, `title`, `subtitle?`, `trailing?`, `selected?`, `onPress`, `minHeight?` | Conversation and customer rows |
| `PaneLayout` | `children`, `direction: 'row'` | View-based; not `Screen` |
| `FloatingBottomNav` | `items: {key,label,icon,badgeCount?}[]`, `activeKey`, `onSelect` | Mobile; renders only items given |

Existing gaps [V]: `Button` `sm` is 40 pt (`button.tsx:17-21`); `Screen` cannot host panes or lists; `Pressable` pressed state is opacity 0.72 plus `surfaceMuted` (`pressable.tsx:21-24`); no `testID` used in source.

**Inbox components**

| Component | Props (sketch) | Notes |
|---|---|---|
| `InboxShell` | `mode`, `list`, `detail`, `panel \| null`, `panelOpen`, `onTogglePanel` | Panes labelled; toggle must not remount thread |
| `InboxTabs` | `value`, `counts?`, `onChange` | Four tabs only: All, Unread, Needs Action, Resolved. Counts from server |
| `InboxSearchInput` | `value`, `onChangeText` (300 ms debounce), `activeFilterCount`, `onOpenFilters` | Name "Search conversations". Queries under 3 characters are not sent; 100-character maximum (server rule: 422 `validation_failed` on `fields.q`) |
| `InboxFilterSheet` | `visible`, `value`, `onApply`, `onReset`, `onClose` | P0: channel and date range; sends only `channelId`, `from`, `to` (the server rejects unknown filters) |
| `ConversationList` / `ConversationRow` (memo) | `tab`, `q`, `filters`, `selectedId`, `onSelect` / `item`, `selected`, `onPress` | Keyset pages; avatar, bold name if unread, glyph, time, preview, badge, needs-action marker |
| `ChatHeader` | `conversation`, `mode`, `canCreateOrder`, `canManageStatus`, `onOpenCustomer`, `onBack?`, `callbacks` | Primary: Create Order (only with callback), Resolve or Reopen. More: Mark as unread; Flag or Remove Needs Action. The flag is shown only when status is `open` or `pending` (the server's active set; a write on a resolved conversation returns 422). No mute, block, snooze, assign or priority |
| `MessageList` | `conversationId`, `readCursor`, `callbacks` | Inverted `FlatList`; older pages on end-reached; "New messages" pill |
| `TimelineEventCard` | `event`, `onOpenOrder` | Staff-only order-draft card: "Internal, not sent to customer", items, INR total, status chip, "View order"; no ticks |
| `Composer` | `conversationId`, `channel`, `window`, `mode` reply/note, `onOpenTemplatePicker` | §7 |
| `AttachmentTray` | `items: {id,name,status,progress?}[]`, `onRetry`, `onRemove` | Per-item status |
| `QuickReplySheet`, `TemplatePicker` | `visible`, `query` / `channelId`, `conversationId`, `onSent` | Client filter; APPROVED templates only |
| `WindowBanner`, `ChannelStatusBanner` | `window`, `channelType`, `onSendTemplate` / `channel`, `role`, `onReconnect` | §6 |
| `CustomerPanel` | `conversationId`, `customer \| null`, `role`, `callbacks`, `onClose` | Also used full-screen as `CustomerProfileModal` (FE-D3) |
| `EmptyInbox`, `ConnectChannelCta`, `NoConversationSelected` | per channel status and role | §6 |

**Customer panel order (mockup notes, §13):** header; contact rows (phone, email, address, each copyable; missing hidden); stats (orders, total spent in INR from paise, customer since; "No orders yet"; no balance); tags (removable, add with suggestions); recent orders (up to three); internal notes (distinct from thread private notes); "Open customer profile". No assignment in P0. Sections load, fail and hide per section.

**Bubbles**

| Row kind | Component | Rules |
|---|---|---|
| text in or out; outbound pending or failed | `TextBubble` (`status`) | Tappable URLs; failed shows safe error copy, text kept, and Retry only while the reply window is open (with an expired window, WhatsApp offers the template action and Instagram offers no retry) |
| private note | `PrivateNoteBubble` | Note surface, dashed border, lock, "Private note · not sent to customer"; no ticks |
| media (image, video, audio, file) | `MediaBubble` | Signed URL via `useAttachmentUrl`; states pending, "Media unavailable" (Retry), "Media expired" |
| template (outbound) | `TemplateBubble` | Label "Template", distinct from quick replies |
| location, contact card, story or share, unsupported | `PlaceholderBubble` (variant) | Labelled text; link only if server gives one |
| activity | `ActivityLine` | Centred muted line |

`deliveryTickFor(channelType, status)` is pure. WhatsApp: sent shows a single check; delivered and read show a double check. Instagram: any non-failed status shows a single check, because a verified read signal does not exist yet. Incoming, private and activity rows show none.

## 3. Tokens and design system

| Token | Light and dark | Use | Target | Status |
|---|---|---|---|---|
| `primary`, `onPrimary` | exists | Send, primary actions, selected tab text | `onPrimary` on `primary` 4.5:1; `primary` on `surface` 4.5:1 (about 6.3:1 light by hex arithmetic) | Reuse; no `accent` |
| `focus` | exists; value change | Focus ring | 3:1 on surface and background | Light `#818CF8` is 2.98:1 (fails) |
| `border` | exists | Decorative edges | none | Light 1.31:1, dark 1.47:1: not for inputs |
| `inputBorder` | new | Input boundary | 3:1 on surface | Keeps `border` unchanged |
| `primarySubtle`, `onPrimarySubtle` | new | Selected row, outgoing bubble, tonal Create Order | 4.5:1 | Replaces the draft `accentSubtle` name |
| `lavenderBackground` | new | Mobile shell behind list and nav | 4.5:1 text | |
| `privateNoteSurface`, `privateNoteBorder` | new | Private note | text 4.5:1; border 3:1 | |
| `noteSurface` | new | Customer internal-note card | 4.5:1 | A warm cue, not a fixed value (§13) |
| `unreadBadge`, `onUnreadBadge` | new | Count badge | 4.5:1 | |
| `channelInstagram`, `channelWhatsApp`, `onChannel` | new | Channel badge | glyph 3:1; name in label | |
| `overlay` | new | Scrim | not text | |

Not added (duplicates): `accent`, `onAccent`, `accentStrong`, `accentSubtle`, `focusRing`. Every light key needs a dark counterpart; `ThemeColors` enforces key sets and `packages/theme/__tests__/theme.test.ts` checks parity. Values need design sign-off (Q-FE-8) and are never copied from mockup pixels (AGENTS §9).

- Spacing `xs`-`xxl`; radius `full` for avatars and pills, `md` for inputs and buttons, `lg` for cards and bubbles; typography variants only (`title`, `label`, `body`, `caption`); shadows only on nav and drawers.
- Pane widths are constants in `constants.ts`, not tokens: list 390, panel 330, thread minimum 480. These are provisional values from the mockup (§13), to be validated by design (Q-FE-8); the 1280 threshold follows from their sum plus dividers and sidebar.
- Unistyles: read breakpoints only via `rt.breakpoint`. Never use `Display` or `Hide` to choose a navigator. `mq` in `StyleSheet.create` needs `@repo/inbox` added to babel `autoProcessImports` [VER]. Set `nativeBreakpointsMode` explicitly before tuning tablet thresholds (SP-08 rotation and split-view test).

## 4. Responsive behaviour (AGENTS §6, §7, §9)

| Mode | Width | Devices | List | Thread | Customer panel | Navigation |
|---|---|---|---|---|---|---|
| `pending` | unknown | First frame; server render | Skeleton shell; no navigator | none | none | none |
| `stack` | below 768 | Phones; narrow web | Full screen; thread pushed | Back, name, avatar (opens profile) | Full-screen `Modal` from header | Floating nav on list only; hidden on thread and with keyboard open |
| `split` | 768 to 1279 | Tablets (portrait lock, Q-FE-2); mid web | Left | Right, full remaining width | Overlay drawer; scrim; Escape (web) | App sidebar behind toggle (Q-FE-3) |
| `splitDocked` | 1280 and up | Desktop web | Left | Centre | Docked; open or closed | Foundation app sidebar |

- iPad portrait (768 to 834 pt) is `split`. Landscape is locked (Q-FE-2); if unlocked, iPads below 1280 pt stay `split`.
- Mobile list and nav sit on `lavenderBackground`; no greeting or promo banner. Nav shows built modules only (Q-FE-13).
- **DividerHandle (AGENTS §7).** Open: 1 px divider, 32 px button centred on it, right chevron, label "Collapse customer panel", `expanded: true`. Closed: panel not rendered, no icon rail; handle on the thread's right edge, left chevron, label "Expand customer panel", `expanded: false`. Web: tab order after composer; Enter or Space toggles; focus stays. `hitSlop` to 44 pt. Preference `inbox.prefs.v1:{ws}:customerPanel`, default open, persisted only in `splitDocked`. No drag resize.
- **Static export.** `(workspace)` routes pre-render; breakpoint unknown on server, so the skeleton comes first (SP-08). No module-scope `window`, `document`, `navigator`, storage or AppState access in `@repo/inbox`.

## 5. Data layer

**5.0 Conventions.** `…` in every endpoint below means the workspace inbox prefix `/api/workspaces/:workspaceId/inbox` (§11 DEC-F). Errors use `{ error: { code, message, fields? } }`. Customer routes (panel, edits, tags, notes) use the same prefix as a working assumption (Q-FE-15).

**5.1 Query keys** (`inboxKeys` factory; rule `[module, resource, workspaceId, …params]`)

| Key | Use |
|---|---|
| `['inbox','conversations', ws, { tab, q, filters }]` | List, infinite |
| `['inbox','counts', ws]` | Tab and badge counts; the server caps each at 100 (`min(100, count)`); display "99+" above 99 |
| `['inbox','conversation', ws, id]` | Detail: `readCursor`, `forcedUnread`, `needsActionReason` |
| `['inbox','timeline', ws, id]` | Messages, events, outbox rows; infinite |
| `['inbox','channels', ws]`, `['inbox','setup', ws]` | Channel status; setup readiness (`GET …/setup`) |
| `['inbox','templates', ws, channelId]`, `['inbox','quickReplies', ws]` | APPROVED templates; quick replies |
| `['customers','summary', ws, customerId]` | Panel, linked customers only |
| `['inbox','attachmentUrl', ws, attachmentId]` | Signed URL; staleTime below server TTL [VER] |

Invariant: `workspaceId` at index 2; keys are built only by `inboxKeys` (including the `customers` key); TA-10 checks every key.

**5.2 Hooks** (endpoints under `…`)

| Hook | Endpoint | Stale | Notes |
|---|---|---|---|
| `useConversations` | `GET …/conversations` (keyset) | 30 s | Infinite; `keepPreviousData` with `isPlaceholderData` indicator |
| `useInboxCounts` | `GET …/counts` | 15 s | Refetched on focus, reconnect and each poll (§5.6); invalidated by hints in Phase 2 |
| `useConversation` | `GET …/conversations/:id` | 30 s | Read cursor, forced unread, needs-action reason |
| `useTimeline` | `GET …/conversations/:id/timeline` | 0 | Newest first; focus, reconnect and poll refetch page 1 |
| `useChannels`, `useInboxSetup`, `useTemplates`, `useQuickReplies` | `GET …/channels`; `GET …/setup`; `GET …/templates`; `GET …/quick-replies` | 60 s; 60 s; 5 min; 5 min | Templates APPROVED only |
| `useCustomerSummary` | `GET …/customers/:id/summary` (customer id from `GET …/conversations/:id/customer`) | 60 s | Enabled only when a customer is linked |
| `useAttachmentUrl` | `GET …/attachments/:id/url` | below TTL | Never reuse after expiry |
| `useSendMessage` | `POST …/messages` | none | Mutation, no retry (§5.4) |
| `useRetryMessage` | `POST …/messages/:messageId/retry` (resolve a reconciled outbox entry to its message id); replay the original `POST …/messages` if neither id is known | none | Explicit user action while the reply window is open; reuses the original `clientMessageId` |
| `useMarkRead` | `POST …/read` `{ throughMessageId?, source }` | none | §5.5 |
| `useMarkUnread`, `useSetStatus`, `useSetNeedsAction` | `POST …/unread`, `POST …/status`, `PUT …/needs-action` | none | Optimistic with rollback and toast. `PUT` matches the backend contract |
| `useUploadAttachment` | `POST …/attachments/uploads`, then signed upload | none | `{ attachmentId, uploadUrl, method, expiresAt }`; progress needs XHR [VER] |
| `useCustomerUpdate`, `useLinkCustomer`, `useCustomerTags`, `useCustomerNotes` | `PATCH …/customers/:id`; `POST …/conversations/:id/customer` (create or link; "Add customer details"); `POST`/`DELETE …/tags/:tagId`; `POST`, `PATCH`/`DELETE …/notes/:noteId` | none | Tags optimistic with rollback; notes shown after server confirms |
| `useConnectChannel` | `POST …/channels/{type}/connect`; `…/whatsapp/complete` | none | Invalidates channels and setup |

**5.3 Pagination.** Keyset, opaque cursor from server (`sort_at`, `id`); page size 30; max 100. Conversations: `maxPages` 10 (forward-only); verify the eviction side in SP-08 [VER]. Timeline: newest first, older pages on end-reached; **no `maxPages` until SP-08 shows evicting oldest-loaded pages is safe**, since dropping the newest pages is wrong for a chat. Counts are server values and are never computed from loaded rows.

**5.4 Send lifecycle (FE-D5, FE-D9, FE-D10)**

```text
Tap Send -> new clientMessageId (expo-crypto) -> pendingSendStore.add(...) -> composer clears
POST …/messages { clientMessageId, text | attachments | template, isPrivate? }
  2xx / 202 SendMessageResult      -> store.remove; invalidate timeline page 1 and list
  replay 200 (original or current)  -> show the existing note or current send state; no second bubble
  pre-outbox error                  -> store.remove; restore text and attachments; inline error
  ambiguous or post-outbox error    -> entry becomes failed, text kept; server outbox row takes over after refetch
Retry (explicit only, and only while the reply window is open): POST …/messages/:messageId/retry. If only outboxId is known, reconcile it to its message before retrying (01 requires every outbox row to reference a message).
  If neither messageId nor outboxId is known and server eligibility is still unknown (for example, after a timeout), an explicit Retry replays the original POST …/messages with the same payload and clientMessageId. Do not mint a new key.
  Reconcile the response first. A newly accepted POST, an already sent message, or any result with retryEligible = false must not call /retry.
  For a replayed failed or abandoned send, call /retry only if the reconciled result includes a messageId and retryEligible = true, and the window is still open. Require the duplicate warning confirmation for an abandoned send, and provide its original payload when required (02 §2.7).
  Show partial delivery when partialDelivery = true; after reconciliation, use retryEligible from the server to offer Retry only while the window is open.
Reconcile: server item with same clientMessageId replaces the pending entry; the timeline refetch merges by it (P0). Push upserts merge the same way in Phase 2.
```

| Class | Codes (HTTP) | Client result |
|---|---|---|
| Pre-outbox, restore | `validation_failed` 422 (`fields` shown inline at the field); `window_expired` 409; `channel_disconnected` 409; `template_not_approved`, `template_params_invalid` 422; `attachment_too_large` 413; `attachment_type_unsupported` 415; `forbidden` or `account_suspended` 403; `conversation_not_found` 404; `rate_limited` 429 (returned before the outbox row exists); `service_unavailable` 503 | Remove the pending entry, restore the composer and show an inline error; `rate_limited` toast |
| Pre-outbox, client bug | `idempotency_conflict` 409 (same key, different request content) | Restore; next attempt uses a new key |
| Auth | `unauthorized` 401 | A 401 triggers a session re-check (foundation task); the existing session gate then routes to sign-in if the session is gone. Sends are never retried automatically |
| Ambiguous, failed row (the send route normally returns 202; provider outcomes arrive later on the message as `deliveryError.code`, so the HTTP codes below only occur for network failures or synchronous routes) | network or timeout; `provider_unavailable` 502/503; `provider_rejected` 422 after outbox; `internal_error` 500; `unknown_outcome` | Failed row; keep text. After a timeout with neither server ID nor eligibility known, allow explicit replay of the original POST with the same payload and `clientMessageId` while the reply window is open. Once reconciled, offer Retry only if `retryEligible` is true and the window is still open. Never resend automatically. Show "Not confirmed" from `sendAbandoned`, including after outbox expiry |

`duplicate_client_message` is not a code the client handles; a replayed `clientMessageId` returns 200 (replay row). **Why an in-flight store (FE-D9):** a page-1 timeline refetch replaces cache pages and would drop pending entries; server outbox rows already appear in the timeline. **Restore rule:** restored text goes above text typed since, with a newline; restored attachments join the tray. **Resolved thread:** a seller reply is allowed while the window is open. The conversation reopens when the send reaches `sent` (Meta accepted it; DEC-D default); a failed or abandoned reply leaves it resolved. The client never changes status optimistically on send.

**5.5 Mark-read**

| Trigger | Call | `source` | `throughMessageId` |
|---|---|---|---|
| Thread visible, page 1 loaded, app active | Yes | `open` | Newest message rendered at the bottom |
| Incoming message while at bottom, thread focused | Yes | `arrival` | That message. In P0 arrivals are seen on the poll or focus refetch |
| Incoming while scrolled up; list refresh; background | No | | |
| After Mark as unread on this thread | No call at all until user leaves and reopens | | |

`open` clears forced unread; `arrival` never does. The server returns 404 `message_not_found` when `throughMessageId` is not in the conversation. Optimistic: clear the row's `hasUnread` and the count only when `throughMessageId` is the conversation's newest message; otherwise invalidate the row and counts and let the refetch decide, because the thread may open at an unread divider. Rollback on error. Client sends uuids only, never `seq`.

**5.6 Refresh (P0) and realtime (Phase 2)**

**P0: no push.** The inbox stays fresh by refetching. Focus, reconnect and coming back online refetch list page 1, the open thread page 1 and its detail, counts and channels. While the app is active and the inbox is mounted, the same set is polled every 20 s. Native: going to the background stops polling; returning to the foreground refetches and resumes polling. Web: a hidden tab stops polling; a visible tab refetches. A row can leave Resolved on any refetch or poll (DEC-D), so the Resolved count may fall within 20 s while active; no toast. Mark-read arrivals (§5.5) are detected by the same refetch.

**Phase 2: push (not built in P0).**

- `InboxRealtimeSource`: `subscribe(workspaceId, onHint) → unsubscribe` plus status callbacks. The app shell supplies it. `InboxRealtimeProvider` mounts it once per workspace session in the `(workspace)` layout, so counts update everywhere. Screens do not change when a source is added. Hints carry ids and versions only.
- Transport is an authenticated API-hosted SSE stream (Supabase Realtime is not used). SP-07 confirms the native client can carry the Better Auth `Cookie` on a streaming request.
- With push live, polling becomes a fallback (starts 10 s after the push channel stops being joined, runs every 20 s), and a 5-minute safety refresh runs while joined (02-database-and-semantics, realtime client rules).
- Where 02-database-and-semantics differs in wire detail (payload fields, token TTL), that file governs the wire contract; the table below governs cache actions.

| Hint | Payload | Cache action (Phase 2) |
|---|---|---|
| `inbox.message.upserted` | `conversationId`, `messageId`, `version`, `conversationVersion` | If the timeline is cached and its copy of the message is missing or older (compare the message version), refetch or invalidate the loaded page containing an older copy; if the message is absent from the loaded pages, refetch page 1. In either case invalidate the list. The conversation version is not used for message freshness |
| `inbox.timeline.upserted` | `conversationId` | Refetch page 1 |
| `inbox.conversation.upserted` | `conversationId`, `version` | Ignored unless newer than cached; then invalidate detail and list |
| `inbox.conversation.read` | `conversationId`, `memberId`, `conversationVersion` | Debounced refetch of list and counts; no in-place patch |
| `inbox.counts.changed` | none | Invalidate counts |
| `inbox.channel.status_changed` | `channelId`, `status`, `version` | Ignored unless newer than cached; then invalidate channels and setup |

Phase 2 coalesces per key over 250 ms and dedupes by id. Native push lifecycle (background unsubscribe, foreground resubscribe, token refresh) is part of SP-07.

**5.7 Errors, network, lifecycle**

| Code or condition | UI state |
|---|---|
| `forbidden` | Inline permission state; action hidden |
| `workspace_not_found`, `conversation_not_found`, `channel_not_found` | "This conversation is no longer available." Back; no detail about other workspaces |
| `window_expired` | Refetch detail; WindowBanner |
| `channel_disconnected`, `provider_unavailable`, `service_unavailable` | ChannelStatusBanner or inline retry; draft kept |
| `validation_failed` | Field errors from `fields` shown at the field (for example `fields.q` on search, `fields.status` on needs-action); no toast |
| `message_not_found` (mark-read) | Refetch timeline page 1; no toast |
| `attachment_*`, `template_*` | Tray item error or picker and field errors |
| `rate_limited` | Toast |
| `unknown_outcome`, `internal_error`, network, any other code (`unknown_error` fallback) | Failed row (sends) or generic error with Retry |

- The inbox parses only the nested envelope. Auth errors still arrive flat in places; a foundation task moves them to the nested form (§11 DEC-F), so no dual parsing is added.
- `fetch` rejects with TypeError: treat as offline; banner; keep drafts; never auto-send.
- `onlineManager` needs a network-status source. AGENTS §5 requires one, so `expo-network` is added (§8.4). Web: `navigator.onLine` events in an effect.
- AppState calls `focusManager.setFocused`; web reads visibility in an effect.
- Queries retry once only on network errors and 5xx (not 4xx, except 429). This changes the global `retry: 1` in the foundation task. Mutations keep `retry: false`. Errors never cached as data.
- Logout: `queryClient.clear()`, drafts, prefs and in-flight store reset. Workspace switch: remove queries whose key[2] differs; reset drafts and in-flight store.

**5.8 Drafts and prefs (FE-D6).** Store exposes `get`, `set`, `clear`, `subscribe` per `(workspaceId, conversationId)`; components use `useSyncExternalStore`. Adapter: AsyncStorage on native (added), `localStorage` on web (guarded), memory for tests and SSR; built lazily. Keys `inbox.draft.v1:{ws}:{conv}`. Saved debounced (500 ms, proposal). Cleared when text moves into the pending entry (FE-D10) and restored with it on pre-outbox error; cleared on logout and switch; attachments not persisted. Clearing at tap means a kill mid-send cannot restore text that a server outbox row already holds; text not yet received by the server is lost on kill (Q-FE-6). Not SecureStore: drafts are personal data but are not credentials, so SecureStore is not used (storage choice in Q-FE-6).

## 6. States

| State | Surface | UI |
|---|---|---|
| Layout pending | Shell | `InboxLayoutSkeleton`; no navigator |
| Loading | List; thread; panel; tabs | Six skeleton rows; skeleton messages; section skeletons; chip skeleton (no number) |
| No channel | List | Callers with `channels.manage`: Connect Instagram and Connect WhatsApp cards. Others: "Ask an owner or admin to connect…" |
| Setup incomplete | List | "Setting up messaging…" with retry (`…/setup`) |
| Connected, empty | List | "No conversations yet" plus channel line; empty tab copy (Q-FE-10) |
| No results | List | "No conversations match." Clear filters |
| No selection (split) | Detail | "Select a conversation to see messages." No illustration |
| Empty thread | Thread | "No messages yet" |
| Error | List, thread, panel | Inline error and Retry; existing rows kept |
| Offline | Top of list or thread | Banner; draft kept; no auto-send |
| Channel disconnected, reauth, error | Composer and banner | Reason; replies disabled, private notes still available; Reconnect (`channels.manage`) or owner note (others) |
| Window closing soon | Banner | Server `expiresAt` in workspace time |
| Window expired, WhatsApp | Composer | "Send approved template" replaces the reply body; note mode remains |
| Window expired, Instagram | Composer | Explanation; free-form input absent (not disabled); note mode remains |
| Template picker | Sheet | Loading, "No approved templates for this language", error with Retry; params errors with `role="alert"` |
| Send pending / failed / pre-outbox | Bubble or composer | Clock; alert with safe copy and Retry (text kept); text restored with inline error |
| Attachment | Tray | Uploading, failed (retry), too large, unsupported (remove) |
| Unsupported inbound | Bubble | "Unsupported message" |
| Private-note mode | Composer and bubble | Note surface; "Private note — not sent to customer" |
| Customer not linked | Panel | "Customer details not linked yet"; "Add customer details" |
| Permission denied | Any | Inline; action hidden, not disabled |
| New messages while scrolled up | Thread | Pill with count; no auto-scroll |
| Long text | Rows, header, bubbles | One-line truncation in rows and header; bubbles wrap |

## 7. Composer

| Behaviour | Specification |
|---|---|
| Modes | Segmented control: Reply or Private note. Note mode allowed when the channel is disconnected or the window is closed; text only in P0 (Q-FE-12) |
| Keys | Web: Enter sends, Shift+Enter newline. Native: return inserts newline; send button sends |
| Length and disable reasons | Both modes disable submit for empty or invalid text or a submission in progress. Reply mode uses the channel length limit and checks the channel connection, window and pending uploads. Note mode uses the local note text limit and ignores provider and reply upload state. Show the applicable reason in the accessibility hint |
| Attach | One paperclip "Attach file" menu: Photo (`expo-image-picker`), Document (`expo-document-picker`). No separate image button (AGENTS §7; the mockup showed one) [P]. Pre-check mirrors `attachmentLimits`; server authoritative |
| Web paste and drop | Validated like the picker; enhancement only |
| Quick replies | Lightning "Quick replies" button and "/" at start of text open `QuickReplySheet`. Hidden in note mode. Insert, focus stays, nothing sends; variables expanded server-side; undefined variables confirm (Q-FE-5) |
| Templates | WhatsApp expired: `TemplatePicker` (APPROVED only; optional `?language=` filter, default all APPROVED variants) then params form (react-hook-form and zod, §8.4), preview, send. Instagram: none |
| Emoji | P0 default: OS keyboard only, no button. Conflicts with AGENTS §7 and the mockup (§13); Q-FE-4 |
| Product share, typing | Product share hidden until products ship; no typing indicator |
| Drafts | Restored on mount; saved debounced; cleared when text moves to pending (FE-D10); restored on pre-outbox error |
| Focus and keyboard | Focus stays in input after send. `KeyboardAvoidingView` (native) and safe-area inset; test iOS and Android |
| Channel unavailable | Reply input disabled with reason; draft kept. Private note input and submit stay available |

## 8. Accessibility, i18n, performance, dependencies

**8.1 Accessibility**

| Area | Requirement | Test |
|---|---|---|
| Targets and labels | 44 pt native; 24 CSS px web; `hitSlop`; required label on icon-only controls | TA-12 |
| Tabs and badges | `tablist`/`tab`, selected; name includes count ("Unread, 24 conversations"); badge "3 unread messages"; "99+" cap | TA-02, TA-04 |
| Rows | Button role; composed label; selected state; text scaling with `minHeight` | TA-03 |
| Handle and sheets | Labelled button with expanded state; sheets, modals and drawer: focus in and back, Escape (web), Android back; scrim closes | TA-01 |
| Live regions | Banners `role="alert"` on change only; new messages announced at bottom only, throttled [VER] | TA-05 |
| Colour | Never the only signal: needs action, failed, private note, unread, channel all carry text | TA-06 |
| Motion | Skeleton animation off under reduced motion [VER] | TA-12 |
| Web keyboard | Order: list, header, thread, composer, handle, panel; arrows roving in tablist and list (SP-08); Enter opens or sends; Shift+Enter newline; Escape closes. No Alt-key shortcuts in P0 | TA-12 |
| Copy and language | "Copied" via live region; `lang="en"` in `+html` | TA-09, TA-11 |
| Composer | Never hidden by keyboard or home indicator | M-02 |

Role props: use `role` and `aria-*` on web and native accessibility props on native, through primitives [VER RN 0.86].

**8.2 i18n.** No i18n library is installed and AGENTS.md has no i18n rule; existing app copy is bare (`_layout.tsx:47`). Typed `inboxStrings` in `constants.ts`; no bare strings in inbox JSX; product name constant "SellerDesk". `Intl`: INR `en-IN`; workspace timezone (default `Asia/Kolkata`); machine values mapped to labels. Defer `react-i18next` until needed (Q-FE-7).

**8.3 Performance**

| Concern | Rule |
|---|---|
| Lists | `FlatList` keyed by id; memoised rows and bubbles; stable callbacks; `initialNumToRender` and `windowSize` set in SP-08; no `getItemLayout` |
| Thread | Inverted `FlatList`; `maintainVisibleContentPosition` on native and RN Web [VER, SP-08] |
| Re-renders | Composer owns text state; panel, filters and typing do not re-render the list |
| P0 refresh | Page-1 refetch only; no polling while backgrounded. About five GETs per 20 s per active device; confirm against API rate limits before release (R11) |
| Phase 2 realtime | 250 ms coalesce per key; page-1 refetch only; derived rows via `useMemo` |
| Budgets (unmeasured) | Cached tab switch under 100 ms; cached thread open under 300 ms (mid-tier Android); Send to pending on next frame; P0 freshness: a change is visible within one poll interval (20 s) while active, and immediately on focus or reconnect; Phase 2 hint to update p95 under 1 s; web bundle size recorded in CI |

**8.4 Dependencies** (AGENTS §10: maintenance, security and release evidence; check frozen-lockfile CI first)

| Need | Installed | Decision |
|---|---|---|
| Virtual list, keyboard, sheets | FlatList, KeyboardAvoidingView, RN Modal | Use core; own sheet; no `@gorhom`; keyboard-controller only if device test fails |
| Network status | No | Add `expo-network` (first-party; required by AGENTS §5) [VER SDK 57] |
| Drafts and prefs | No | Add `@react-native-async-storage/async-storage` [VER] |
| Icons | No | Add `@expo/vector-icons` (font, no SVG dependency) [VER RN Web; glyphs for double check] |
| Copy; pickers | No | Add `expo-clipboard`; `expo-image-picker`, `expo-document-picker` with permission strings [VER] |
| `clientMessageId` | No | Add `expo-crypto` `randomUUID` [VER] |
| Forms | `react-hook-form` 7.92 and `zod` 4.6.6 are used by `packages/auth`; not importable from `apps/expo` | Reuse the same versions; add where the inbox code needs them; resolver with zod 4 [VER] |
| Images, dates | RN `Image`; `Intl` | Use; `expo-image` only if SP-08 shows decode churn; check Hermes `timeZone` [VER] |
| Realtime client | No | Phase 2 only, after SP-07 decides the transport. Not added in P0 |
| State, E2E | No Zustand; no Playwright | `useSyncExternalStore`; web E2E not in P0 gate (Q-FE-9) |

## 9. Test plan

**Stack.** jest-expo 57.0.6; RNTL 14.1.0; Unistyles mocks in `setupFiles`. `packages/inbox/jest.config.cjs` mirrors `packages/ui`. Pure modules (`format`, `drafts`, `send`, `api/inboxErrors`, and the realtime source interface) target 90% lines. Route adapters under `apps/expo/__tests__/app/(workspace)/inbox/` with `expo-router/testing-library` (`renderRouter`) [VER], because `src/app` is excluded from coverage. Fakes: typed stub `ApiClient` via `ApiClientProvider`; fake realtime source (Phase 2); fake timers; `createQueryClient()` with retry off. No msw (not installed). Fixtures only in tests.

TA-nn IDs are local to this table. Cases marked "Phase 2" are not part of the P0 gate.

| ID | Area | Example cases | Type |
|---|---|---|---|
| TA-01 | Shell and modes | Unknown breakpoint: skeleton, no navigator; `xl` docked; `md` overlay drawer; handle label and expanded state; no icon rail | RNTL, unit |
| TA-02 | Tabs, search, filters | Four tabs only; tab change sends tab only; "99+" cap; debounce 300 ms; query under 3 characters not sent; over 100 characters blocked; filter apply sends only `channelId`, `from`, `to` and resets cursor | RNTL |
| TA-03 | List | Next page appends; duplicate id dropped; refetch keeps selection; error keeps rows; no-results with Clear filters; a resolved row that receives a customer message leaves Resolved on refetch and the Resolved count drops (DEC-D) | RNTL, unit |
| TA-04 | Row and menu | Badge hidden at 0; no mute, block or snooze; Flag hidden when status is resolved; unrelated change does not re-render row | RNTL |
| TA-05 | Thread logic | Date labels in workspace timezone at midnight; grouping at 59 s and 61 s; unread divider; pill when scrolled up | unit |
| TA-06 | Bubbles, ticks | Instagram `read` shows single check only; WhatsApp follows status; private note and timeline event show no ticks; failed shows alert and Retry | unit, RNTL |
| TA-07 | Composer and send | Enter sends on web; tap clears composer and adds pending; 2xx removes it; pre-outbox error restores above new text; ambiguous keeps text in failed row; replay no second bubble; retry after reconciliation reuses the key and requires server eligibility; missing both ids replays the original POST and key only while the window is open; sent or ineligible replay does not retry; partial Instagram delivery blocks retry; disconnected or expired reply mode does not block private note submission; timeout never auto-resends; seller reply on resolved thread shows status open only once the send reaches `sent`; failed or abandoned reply leaves it resolved; client never flips status on send | RNTL, fake client |
| TA-08 | Window and channel | WhatsApp expired shows template action; Instagram expired has no input; `closing_soon` shows server time; refetch at `expiresAt`; clock alone never sets expired; failed send offers Retry only while the window is open (WhatsApp: template action instead) | RNTL, fake timers |
| TA-09 | Customer panel | Sections and zero states; no balance field; tag rollback; note waits for server; copy announced | RNTL |
| TA-10 | Data layer | Key[2] is workspace for every key; logout clears; switch removes other workspaces; errors not cached; `validation_failed` fields map to inputs | unit |
| TA-11 | Platform | Modules import in node without window or storage; `expo export --platform web` in CI | unit, CI |
| TA-12 | Parity and a11y | Every P0 action reachable by keyboard (web) and touch (native); labels; reduced motion; 44 pt | RNTL |
| TA-13 | Mark-read | `open` with bottom message id; `arrival` at bottom; scrolled-up arrival sends nothing; no calls after Mark as unread; `message_not_found` refetches; rollback | unit, fake client |
| TA-14 | Refresh and realtime | P0: focus, reconnect and online refetch the §5.6 set; poll every 20 s while active; background stops polling; foreground refetches and resumes; errors keep rows. Phase 2: unseen message id refetches; lower version ignored; timeline hint refetches; coalesce per key over 250 ms; push source swapped in without screen changes; polling starts 10 s after the push channel stops being joined | unit, fake timers |
| TA-15 | Contracts | Inbox DTO schemas in `packages/contracts`; count capped at 100; customer PATCH and DELETE shapes; error envelope parsed as nested `{ error: { code, message, fields? } }` | unit |

**Native E2E (Maestro; replaces smoke.yml):** M-01 empty state by role; M-02 send with pending then sent; M-03 tab counts; M-04 offline send, explicit retry, no duplicate; M-05 expired WhatsApp, approved template; M-06 mobile profile tag add and remove; M-07 resolve, reopen, mark unread; M-08 Create Order stub. Web E2E outside P0 gate.

## 10. Risks, unknowns and spikes

| ID | Risk or unknown | Impact | Owner | Spike or action | Blocks |
|---|---|---|---|---|---|
| R1 | **Realtime on native (Phase 2).** SSE or fetch-stream on React Native, AppState teardown and reconnect are untested | Phase 2 only: missed or stale hints; battery | Frontend | SP-07 | Phase 2 push only |
| R2 | **Navigator swap and hydration.** Breakpoint undefined on first render; static export; crossing md or xl swaps Stack for Slot | State loss; web hydration mismatch | Frontend | SP-08 (layout and static export; tab, filters, scroll survive a swap) | Shell |
| R3 | **Inverted list.** `maintainVisibleContentPosition` on RN Web; 100+ rows on mid-tier Android; `maxPages` eviction side | Jumping thread; memory | Frontend | SP-08 (list and thread) | Thread, list |
| R4 | **RN Web modal and drawer.** No focus trap, Escape or focus return; Android back | Keyboard users trapped or lost | Frontend; Design for focus order | SP-08 (focus bridge for drawer and sheets) | Drawer, sheets |
| R5 | **Unistyles mode.** `nativeBreakpointsMode` not yet set; babel processes `@repo/ui` only | Wrong tablet mode | Frontend | SP-08 (rotation and split-view test) | Layout modes |
| R6 | **Send semantics.** Client must handle `unknown_outcome` and `idempotency_conflict` exactly as §5.4 | Double sends or silent loss | Frontend; Platform for the contract | Contract tests against the backend send contract; TA-07 | Send |
| R7 | **Connect return.** Instagram return path and native app scheme are not decided; scheme is the template value | Connect broken | Product; Platform | Q-FE-14; set the scheme | Connect |
| R8 | **Dependencies.** 17 named packages absent; CI `--frozen-lockfile` drift not re-verified | Installs break CI | Frontend; Platform for lockfile | Fix lockfile drift first; add each dependency with its [VER] check | All |
| R9 | **Tokens and contrast.** Focus 2.98:1; input border 1.31:1; values unsigned | Late accessibility failures | Design | Q-FE-8 design sign-off before primitives | Primitives |
| R10 | **Create Order.** Orders route absent; callback target not defined | Button hidden until orders ships | Frontend; orders module owner | Hide until route exists; orders owner sets the target | Composer header |
| R11 | **P0 polling load.** About five GETs per 20 s per active device; `rate_limited` possible at scale | Rate limits; battery; server load | Platform; Frontend | Measure against API limits before release; lengthen interval if needed | Release |

**Top five for the caller:** R2, R3, R4, R6, R8. R1 (realtime) is Phase 2 and is not on the P0 critical path. **Spike order:** SP-08 layout first (navigator swap, static export, tab, filter and scroll survival), then SP-08 list and accessibility (FlatList or FlashList, `maxPages` eviction, inverted list, RN Web keyboard and focus), then SP-07 when Phase 2 is scheduled. Record each spike's result in this section when it runs; task tracking is in 05-implementation-tasks.

## 11. Decisions

- **DEC-A Native build.** The app is native (Expo) and no Chatwoot instance is deployed. Channel status uses the backend enum (`connecting`, `connected`, `reauthorization_required`, `disconnected`, `error`). Setup readiness (Meta app, webhooks, token) is a separate native check, `GET …/setup`.
- **DEC-B Identity: Better Auth cookies.** Web sends `credentials: include`; native sends the `Cookie` header from `authClient.getCookie()`. The inbox needs no Supabase JWT and never handles cookies, tokens or identity; `@repo/inbox` reads `useApiClient()`. The api-client keeps the existing cookie transport. The cookie injection currently sits in `apps/expo/src/app/_layout.tsx`, while AGENTS wants auth headers centralised in `@repo/api-client`; a small foundation task moves it. The implementation is not decided here.
- **DEC-C Realtime.** P0 ships refetch on focus, reconnect and online, plus a 20 s poll while active (§5.6). Push is Phase 2; its transport is SP-07. The `InboxRealtimeSource` abstraction and the hint rules stay in this file so push can be added without touching screens.
- **DEC-D One conversation per contact per channel.** A new customer message reopens a resolved conversation, and so does a seller reply that reaches `sent` (default); a failed or abandoned reply leaves the thread resolved. Rows can leave Resolved on any refetch or poll, so the Resolved count can drop; no toast.
- **DEC-F API prefix and errors.** Prefix `/api/workspaces/:workspaceId/inbox/...`; `…` in this file means that prefix. Error envelope `{ error: { code, message, fields? } }`. Some auth errors are still flat `{ code, message }`; a foundation task unifies them to the nested form.
- **Sends.** Composer clears on tap; the in-flight store is keyed by workspace and conversation; error classes as in §5.4; `duplicate_client_message` is not handled; a replayed `clientMessageId` returns 200; Retry is explicit and reuses the key.
- **Customers.** Customer edits use `PATCH`; needs-action uses `PUT` (backend contract); customer routes use the inbox prefix (Q-FE-15).
- **Routes.** `connect/whatsapp.tsx` is added outside `(workspace)`; the Instagram return route waits (Q-FE-14). Create Order is hidden until its route exists.
- **Tokens.** Reuse `primary`, `focus` and `border`; add only the §3 names. No `accent*` or `focusRing`.
- **Search.** Sent only with 3 to 100 characters (server rule).
- **Time.** Workspace timezone with `Asia/Kolkata` default; 60 s message grouping gap.
- **Keyboard.** No Alt-key shortcuts in P0.
- **Tests and E2E.** Tests live in `__tests__/` (AGENTS §3); `smoke.yml` is replaced by the Maestro flows in §9.
- **Dependencies.** No realtime client library is added in P0. Others as in §8.4.
- **Spikes.** SP-07 (realtime transport, Phase 2) and SP-08 (layout, list and accessibility, P0). No other spike IDs.
- **Frontend defaults.** FE-D1 to FE-D11 in §0.

## 12. Open questions

| ID | Question | Proposed default | Owner |
|---|---|---|---|
| Q-FE-1 | Are md (768) and xl (1280) the right mode thresholds? | Theme breakpoints as in §4; re-check on tablets and rotation (SP-08) | Design |
| Q-FE-2 | Keep the iPad portrait lock, or allow landscape? | Keep the portrait lock; `split` covers 768 to 1279 pt if unlocked | Product |
| Q-FE-3 | In split mode, is the app sidebar visible or behind a toggle? | Behind a toggle | Design |
| Q-FE-4 | Emoji in P0: OS keyboard only, or an emoji picker? | OS keyboard only (conflicts with AGENTS §7; needs sign-off) | Product |
| Q-FE-5 | Quick replies with undefined variables: insert anyway, or confirm first? | Confirm before insert | Product |
| Q-FE-6 | Draft persistence: AsyncStorage for text only, cleared on logout, and acceptable for personal data? | Yes: text only, no attachments; privacy sign-off before release | Privacy |
| Q-FE-7 | When is an i18n library needed? | Typed `inboxStrings` now; defer `react-i18next` | Frontend |
| Q-FE-8 | Token values and pane widths (list 390, panel 330, thread minimum 480) | Names in §3 as written; values pending design sign-off | Design |
| Q-FE-9 | Is web E2E part of the P0 gate? | No; Maestro only for the P0 gate | Frontend |
| Q-FE-10 | Copy for empty tabs | One generic line for all four tabs: "No conversations here." | Product |
| Q-FE-11 | Does the composer clear on tap or on acceptance? | On tap (FE-D10), restored on pre-outbox errors; sign-off needed before composer work | Product; Frontend |
| Q-FE-12 | Are private notes text only in P0? | Yes | Product |
| Q-FE-13 | Mobile navigation with only one built module (Inbox) | Show built modules only; Inbox alone is acceptable | Product |
| Q-FE-14 | Instagram connect return on native: which return path and which app scheme? | `expo-web-browser` auth session returning to the app scheme; create the route file once the flow is specified; set the scheme (currently the template value `expo-turbo-starter`, env `APP_SCHEME`). The OAuth redirect URI is set in 03-meta-integration | Platform; Product |
| Q-FE-15 | Do customer routes (panel, edits, tags, notes) sit under the inbox prefix? | Yes, the same `…` prefix as §5; if the customers module mounts them elsewhere, only api-client paths change | Platform |

## 13. Mockup notes

Visual reference only. Values come from §3 and §4, not from pixels (AGENTS §9).

- **Layout.** Desktop: left app sidebar, conversation list, chat pane, customer panel on the right. Tablet and mobile follow §4. Mockup pane widths are provisional (Q-FE-8).
- **Conversation list.** Four tabs: All, Unread, Needs Action, Resolved, with search and a filter control. Row content per §2.
- **Chat pane.** Header with contact name, channel and status, and a Create Order button (hidden until the orders route exists, §11). Thread and composer per §2 and §7.
- **Customer panel.** Contact rows (phone, email, address), stat tiles (orders, total spent, customer since), tags, recent orders, and internal notes. Section order as in §2.
- **Stat tiles.** Orders; total spent in INR (from paise); customer since. Zero states as in §2.
- **Notes.** Internal customer notes use the `noteSurface` token (a warm cue, not a fixed colour value). They are distinct from private thread notes.
- **Conflicts resolved in favour of AGENTS §7.** The mockup shows an emoji button and a separate image button. P0 keeps neither: emoji is the OS keyboard (Q-FE-4), and attachments go through the single paperclip menu (§7).
- **Omitted on purpose.** Promo card; presence dots; fake read ticks (ticks follow the §2 rules); bell; Automations and Reports navigation until those modules are built (Q-FE-13); outstanding balance (no balance field in P0; TA-09).
