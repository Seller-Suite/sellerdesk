# 18 — Frontend specification: `@repo/inbox`, responsive shell and primitives

> **Status: PLAN — specification; nothing implemented.** Binding inputs: `10-architecture-decisions.md` (D1–D24) and `11-target-architecture-and-naming-contract.md` §5–§6 (names are used exactly). `18a-mockup-analysis.md` is a visual reference, not a specification (AGENTS.md §1). Behaviour the decisions do not settle is labelled **proposal** and appears in Open questions (OQ-FE) or Contract change requests (CR-FE).

**Evidence tags.** [V] verified in the repo or an installed package (`path:line`). [I] inferred. [S#] depends on spike S# (doc 10 §5) or a proposed frontend spike FE-S# (CR-FE-14). [NR] not run. **VERIFY** = check compatibility with the installed Expo SDK ~57 / RN 0.86 (or the upstream API) before adding or relying on it. Installed-package checks read the hoisted tree `node_modules/.pnpm/node_modules/*`. No install, build, test or server was run.

## Contents

0 Summary and verified baseline · 1 Package layout and route adapters · 2 Responsive shell · 3 Component specifications · 4 Data layer · 5 Design system delta · 6 Dependency candidates · 7 Platform notes and parity · 8 States matrix · 9 Accessibility checklist · 10 Copy and i18n · 11 Performance rules · 12 Testing · 13 Chatwoot UX checklist disposition · 14 Create Order integration contract · 15 Acceptance criteria · Open questions · Contract change requests

---

## 0. Summary and verified baseline

**Decisions proposed by this spec.** They refine, and do not amend, doc 10.

| ID    | Decision                                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| FE-D1 | Master–detail by route layout: `inbox/_layout.tsx` renders a `Stack` (narrow) or a split layout that hosts `<Slot />` (md and wider). §1.4 |
| FE-D2 | Breakpoints: `stack` below `md` (768) · `split` for `md`–`lg` (768–1279) · `splitDocked` at `xl` (1280) and wider. §2.1                    |
| FE-D3 | Mobile full-screen customer profile is an in-screen full-screen `Modal`. No extra route file. §1.4                                         |
| FE-D4 | Styling stays on the repo pattern (`useUnistyles()` + inline style arrays). §5.8                                                           |
| FE-D5 | Send failures split into pre-outbox (restore the draft) and post-outbox (failed bubble keeps the text). §4.5                               |
| FE-D6 | Drafts and panel preference use a small store over a storage adapter. No Zustand. §4.8                                                     |
| FE-D7 | Lists use RN `FlatList` first. FlashList only if FE-S4 fails. §3.5, §11                                                                    |
| FE-D8 | Copy: a typed English strings module now; an i18n library is deferred. §10                                                                 |

**Verified baseline [V]**

- Routes live in `apps/expo/src/app/`. The root `Stack` declares `index` and `auth` only (`_layout.tsx:22-31`). There is no auth gate and no workspace context (doc 06 §4.5).
- Unistyles 3.3.0. Every primitive styles itself with `useUnistyles()` and inline arrays (`packages/ui/src/button/button.tsx:33,43-58`). The installed 3.3.0 exports `StyleSheet.create` and `configure`, `useUnistyles` and `UnistylesRuntime`. **`createStyleSheet` is not exported** (`react-native-unistyles/lib/typescript/src/specs/StyleSheet/index.d.ts:32`). The brief's wording is corrected in CR-FE-01.
- Breakpoints `xs 0 · sm 480 · md 768 · lg 1024 · xl 1280` are registered (`packages/theme/src/breakpoints.ts:1-7`; `apps/expo/src/theme/unistyles.ts:15-24`) and read nowhere.
- Expo Router: the hoisted tree has **57.0.31**. The manifest says `~57.0.32` (`apps/expo/package.json:33`; doc 06 §3.3). The exports this spec uses exist in 57.0.31: `Stack`, `Slot`, `Tabs`, `Drawer`, `Protected`, `withLayoutContext`, `useSegments`, `useLocalSearchParams`, and the `unstable_settings` route option (`expo-router/build/**/*.d.ts`).
- Unistyles mini-runtime: `useUnistyles().rt.breakpoint` is typed optional (`UnistylesRuntime.nitro.d.ts:16`), so it can be `undefined` before the first layout.
- TanStack Query 5.108.4 ships `focusManager` and `onlineManager` in `@tanstack/query-core` [V]. The current `QueryProvider` uses `retry: 1` for every query and `retry: false` for mutations (`apps/expo/src/providers/queryProvider.tsx:7-8`).
- Hono 4.13.23 client: `headers` may be a function that returns a record or a promise (`hono/dist/types/client/types.d.ts:51`). `createApiClient` accepts only `fetch` (`packages/api-client/src/client.ts:6-12`).
- Installed and reusable: `react-native-reanimated` 4.5.1, `react-native-gesture-handler` ~2.32, `react-native-safe-area-context` ~5.7, `react-native-screens` 4.26.2, `react-native-web` ~0.21.4, `expo-linking`, `expo-status-bar` (`apps/expo/package.json:29-49`).
- Not installed [V, store listing]: `@react-native-async-storage/async-storage`, `expo-image`, `expo-network`, `@react-native-community/netinfo`, `@expo/vector-icons`, `react-native-svg`, `expo-image-picker`, `expo-document-picker`, `expo-audio`, `expo-video`, `@shopify/flash-list`, `uuid`, `expo-crypto`, `expo-clipboard`, `zustand`. Only `@supabase/cli-*` binaries are present (doc 06 §3.1).
- The Unistyles babel plugin auto-processes only `@repo/ui` (`apps/expo/babel.config.js:4-5`).
- App config: `scheme` is the template value `expo-turbo-starter` (`app.config.ts:17,62`). `orientation: 'portrait'` (`:60`), `supportsTablet: true` (`:67`), `web.output: 'static'` (`:79`).
- Jest: `testMatch` is `__tests__/**/*.test.{ts,tsx}` (`apps/expo/jest.config.cjs:7`). Coverage excludes `src/app/**` (`:15`) and requires 90% globally (`:19-26`).
- `@repo/auth` is a users demo (doc 06 §4.4). Nothing in this spec reuses it.

---

## 1. Package layout and route adapters

### 1.1 `@repo/inbox` tree

Names are camelCase inside `src/` and `__tests__/` (AGENTS.md §3). The package directory is kebab-case (`packages/inbox`). Tests mirror `src/` under the package root.

```text
packages/inbox/
├── package.json                  # exports "." -> ./src/index.ts (same pattern as @repo/ui)
├── jest.config.cjs · jest.setup.ts
├── src/
│   ├── index.ts                  # public API (§1.2) — the only import surface for routes
│   ├── constants.ts              # query keys, limits, durations, inboxStrings
│   ├── types.ts                  # types shared by sibling modules (InboxLayoutMode, callbacks)
│   ├── screens/                  # inboxListScreen · conversationThreadScreen · inboxSplitLayout · noConversationSelected
│   ├── components/
│   │   ├── shell/                # inboxShell · customerPanelDrawer
│   │   ├── list/                 # inboxTabs · inboxSearchInput · inboxFilterSheet · conversationList · conversationRow
│   │   ├── thread/               # chatHeader · messageList · deliveryTicks · timelineEventCard
│   │   │   └── bubbles/          # textBubble · privateNoteBubble · mediaBubble · templateBubble · …
│   │   ├── composer/             # composer · composerInput.web.tsx · composerInput.native.tsx · quickReplySheet · templatePicker · attachmentTray
│   │   ├── customer/             # customerPanel · customerProfileModal · customerNotes
│   │   └── states/               # windowBanner · channelStatusBanner · emptyInbox · connectChannelCta
│   ├── hooks/                    # one hook per file, names from §4.2
│   ├── api/                      # inboxApi.ts (typed Hono RPC calls) · inboxErrors.ts (error code -> UI state)
│   ├── drafts/                   # draftStore.ts · storageAdapter.ts
│   ├── realtime/                 # inboxRealtimeEvents.ts (event -> cache action) · inboxRealtimeBridge.tsx (useInboxRealtime)
│   └── format/                   # formatTime.ts · formatMoney.ts · messageGrouping.ts (pure functions)
└── __tests__/                    # mirrors src/, e.g. __tests__/components/list/conversationRow.test.tsx
```

Platform files exist only where behaviour differs: `composerInput.web|native`, and the `realtime` focus bridge if needed. Screens are shared. Prop types sit beside their component. Shared literals go in `constants.ts`, not one file per constant (AGENTS.md §3).

### 1.2 Public API (sketch, `src/index.ts`)

```ts
export { InboxListScreen } from './screens/inboxListScreen';
export { ConversationThreadScreen } from './screens/conversationThreadScreen';
export { InboxSplitLayout } from './screens/inboxSplitLayout';
export { NoConversationSelected } from './screens/noConversationSelected';
export { InboxRealtimeBridge } from './realtime/inboxRealtimeBridge';
export type { InboxCommerceCallbacks, CreateOrderFromConversation, InboxLayoutMode } from './types';
```

Routes import only these exports and `@repo/contracts` types. Routes never import `components/**`, `hooks/**` or `api/**`. The deep-import lint rule already exists [V doc 06 §4.6]. A feature-boundary rule does not (doc 06 §5.6).

### 1.3 Route adapters (`apps/expo/src/app/(workspace)/inbox/`)

| File                         | Role                                                                                                                            | Renders                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `(workspace)/_layout.tsx`    | FND-owned: auth gate (`Protected`/`Stack.Protected`, VERIFY), active workspace context, app shell (FND-09). Not specified here. | Children                                                                                                                       |
| `inbox/_layout.tsx`          | Chooses the layout mode from `useUnistyles().rt.breakpoint` (§1.5).                                                             | `InboxLayoutSkeleton` while `pending`; `Stack` in `stack` mode; `InboxSplitLayout` with the list and `<Slot />` in split modes |
| `inbox/index.tsx`            | `stack`: `InboxListScreen`. Split modes: `NoConversationSelected`.                                                              | —                                                                                                                              |
| `inbox/[conversationId].tsx` | `ConversationThreadScreen` with the id and the commerce callbacks. In `splitDocked` the customer panel is docked inside it.     | —                                                                                                                              |

Route adapter sketch (`inbox/_layout.tsx`):

```tsx
export default function InboxLayout() {
  const { rt } = useUnistyles();
  const mode = inboxLayoutModeFor(rt.breakpoint); // 'pending' until the breakpoint is known (§1.5)
  if (mode === 'pending') {
    return <InboxLayoutSkeleton />;
  }
  if (mode === 'stack') {
    return <Stack screenOptions={{ headerShown: false }} />;
  }
  return (
    <InboxSplitLayout mode={mode} list={<InboxListScreen />}>
      <Slot />
    </InboxSplitLayout>
  );
}
```

`inboxLayoutModeFor` lives in `@repo/inbox`. Route files hold no layout logic beyond choosing between the two navigators. Routes use `typedRoutes` (already on, `app.config.ts:96`). The conversation id is a string param checked by the server (`conversation_not_found`).

### 1.4 Master–detail: decision, risks and rejected options

- **Shape (FE-D1, [I]).** On split widths the layout owns the list, so tab, filters and scroll offset survive selection. Selection in split mode uses `router.navigate` to `/inbox/[conversationId]`, which swaps the `Slot` child. On narrow widths, `router.push` uses native stack back behaviour.
- **Risk 1: navigator swap.** Crossing `md` or `xl` at runtime switches between `Stack` and `Slot`, which can drop state. Mitigation: tab, filters, search text and list scroll offset live in a provider owned by the layout, not in the list screen. Spike FE-S2 must confirm that selection changes do not remount the list.
- **Risk 2: hydration.** `web.output: 'static'` pre-renders routes, and `rt.breakpoint` is unknown on the server (§1.5).
- **Rejected:** a separate `index.web.tsx` master–detail (duplicates logic and fails at narrow widths, AGENTS.md §3); a `[conversationId]/customer.tsx` route (changes doc 11 §5, see §1.6).
- **Mobile full-screen profile (FE-D3).** `ChatHeader` opens an in-screen full-screen `Modal` with `CustomerPanel` content. Android back closes it through `onRequestClose` (VERIFY RN Web `Modal`). Reason: keeps the doc 11 §5 file set, and P0 has no profile deep link. If a profile link is needed later, add `[conversationId]/profile.tsx` through a CR.

### 1.5 First render, SSR and static export

- With `web.output: 'static'` (`app.config.ts:79`), the `(workspace)` routes are pre-rendered. `rt.breakpoint` is `undefined` on the server and before the first layout [I].
- Rule: a breakpoint-dependent layout renders a neutral skeleton shell with no navigator. The real layout mounts after the breakpoint is known. This prevents a hydration mismatch [I, FE-S1].
- No module-scope access to `window`, `document`, `localStorage`, `navigator`, `AppState` or any network-status API in `@repo/inbox`. Storage adapters are constructed on first use (§4.8). The web export is already a CI step (`apps/expo/package.json:13`; doc 06 §4.6).

### 1.6 Dependency rules (doc 11 §5)

- `@repo/inbox` may import `@repo/ui`, `@repo/theme`, `@repo/contracts` (types and Zod), `@repo/api-client`, `@repo/supabase` (realtime helper) and `@repo/utils`.
- It must not import `@repo/orders`, `@repo/customers` or any server package. Create Order, order links and customer-profile navigation arrive as callbacks (§14).
- No imports from `apps/expo` (the `@/` alias) inside `@repo/inbox`.
- Lint: add `no-restricted-imports` for `@repo/orders`, `@repo/customers`, `@repo/api` and `@repo/database` inside `packages/inbox/**` during FND. Not present today (doc 06 §5.6). [I]
- No new route files beyond `_layout.tsx`, `index.tsx` and `[conversationId].tsx`. Any additional file is a CR to doc 11 §5.

---

## 2. Responsive shell

### 2.1 Breakpoint modes

| Mode          | Width (token)                                           | Who gets it                                       | Layout                                                     | Customer panel                                   |
| ------------- | ------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------ |
| `pending`     | Breakpoint unknown (server render, first client render) | —                                                 | Neutral `InboxLayoutSkeleton`, no navigator (§1.5)         | —                                                |
| `stack`       | below `md` (768)                                        | Phones; narrow web                                | List, then thread pushed. Floating bottom nav (FND-09)     | Full-screen `Modal` from the header              |
| `split`       | `md` to `lg` (768–1279)                                 | Tablets; web mid-width                            | List + thread side by side. Sidebar collapsed or as drawer | Overlay drawer from the header; no docked column |
| `splitDocked` | `xl` and up (1280+)                                     | Desktop web; iPad landscape if enabled (OQ-FE-02) | List + thread + docked panel with `DividerHandle`          | Docked; open or closed (§2.3)                    |

**Fit argument for `xl` [I].** 18a §5 implies a ~1200 px desktop threshold, which is not a token. Pane widths from 18a §1: list ~390, panel ~330, thread at least ~480. That gives ~1200 px plus dividers and a collapsed sidebar rail, so about 1280 px is needed. With the sidebar expanded (~270 px, 18a §1A) three panes need ~1470 px. `lg` (1024) cannot hold three panes, so it uses the overlay drawer. The threshold is OQ-FE-01.

### 2.2 Wireframes

Desktop, `splitDocked`, panel open. `(›)` is the collapse handle on the divider:

```text
+----------+-------------+------------------------------+-(>)-+--------------+
| Sidebar  | Tabs·counts | ChatHeader  [Create Order]   |     | Customer     |
| (FND-09) | Search  [F] | [Resolve] [...]              |     | name · sub   |
|          |-------------| MessageList                  |     | Contact rows |
|          | Row (sel.)  |                              |     | Stats        |
|          | Row         |                              |     | Tags         |
|          | Row         | WindowBanner                 |     | Recent orders|
|          |             | Composer                     |     | Notes        |
+----------+-------------+------------------------------+-----+--------------+
```

Desktop, panel closed. The `(<)` reopen handle sits on the right edge of the thread pane and no icon rail appears:

```text
+----------+-------------+-------------------------------------------------(<)-+
| Sidebar  | Tabs·counts | ChatHeader  [Create Order]  [Resolve] [...]         |
|          | Row (sel.)  | MessageList                                         |
|          | Row         | Composer                                            |
+----------+-------------+-----------------------------------------------------+
```

Phone (`stack`):

```text
+-----------------------------+
|  Unified Inbox   [F]        |   (lavender background, no promo banner)
|  [All n][Unread n][Needs n][Resolved n] |
|  Row ........................ |
|  Row ........................ |
|       ( Inbox  Orders  Products  Customers  More )  <- floating pill (only built items)
+-----------------------------+
```

### 2.3 DividerHandle behaviour (AGENTS.md §7)

- **Open.** A 1 px divider (`border` token) separates the thread from the panel. The handle is a 32 × 32 px button centred vertically on the divider with a right-facing chevron. Accessible name "Collapse customer panel", `accessibilityState={{ expanded: true }}`. Touch hit area is at least 44 pt through `hitSlop`.
- **Closed.** The panel is not rendered. There is no icon rail and no placeholder column. The thread takes the full width. The handle sits on the right edge of the thread pane with a left-facing chevron, label "Expand customer panel", `expanded: false`.
- **Keyboard (web).** The handle is in tab order after the composer and before the panel content. Enter or Space toggles. Focus stays on the handle after toggling. The focus ring is visible (A11Y-05, A11Y-07).
- **Persistence.** The open/closed preference is per device and per workspace. It is stored through the storage adapter (§4.8) as `inbox.prefs.v1:{workspaceId}:customerPanel`, default open. It is not stored on the server in P0.
- **`split` and `stack`.** The panel opens as a drawer from the header. The same handle sits on the drawer's left edge (right-facing chevron closes it). Escape closes the drawer on web. Tapping the scrim closes it on web and native. The preference is not persisted in these modes [proposal].
- **Resizing.** P0 has no drag resize. Gesture libraries are installed (§6), so a later drag is possible without new dependencies (VERIFY).

### 2.4 Mobile (`stack`) layout

- The list and the bottom nav sit on the lavender background token (§5.1), per 18a §5. Threads use the normal background.
- The floating rounded bottom nav (`FloatingBottomNav`, §3.20) sits above the bottom safe-area inset. It shows only modules that exist. P0 shows Inbox only (OQ-FE-04). It is hidden on the thread screen and when the keyboard is open [proposal].
- Thread header: back control, customer name and avatar. Tapping the name or avatar opens the full-screen profile (FE-D3).
- Composer sits above the keyboard and the safe area (§7).

### 2.5 Sidebar (FND-09 dependency, not owned here)

- Workspace selector backed by real memberships. Navigation shows built modules only. P0 shows Unified Inbox. Growth items (Automations, Reports) stay hidden until built (AGENTS.md §6).
- Collapsible. Collapsed form is OQ-FE-03 (proposal: hidden behind a toggle, not an icon rail). The AGENTS.md "no icon rail" rule applies to the customer panel (§7) and is not extended here without a decision.
- Account control at the bottom. No promotional card. No notification bell in P0 (18a conflicts 1 and 6).
- The Unified Inbox item badge is `counts.unread` from `['inbox','counts',ws]`. Hidden at 0 (18a §3).
- The inbox consumes `InboxSplitLayout` inside the FND frame and never renders the sidebar.

### 2.6 Tablet and orientation

`orientation: 'portrait'` with `supportsTablet: true` (`app.config.ts:60,67`) locks iPads to portrait. iPad portrait widths of 768–834 pt reach `split`; wider iPads reach `split` or `splitDocked` only if landscape is allowed (OQ-FE-02).

---

## 3. Component specifications

Each entry gives the purpose, a props sketch (TypeScript, sketch only), states, accessibility notes and acceptance criteria. Names follow doc 11 §6 for DTOs and enums. Tokens are named in §5.

### 3.1 InboxShell (`components/shell/inboxShell.tsx`)

Frame for list, detail and panes in split modes. It owns the `DividerHandle` and the panel open state.

```ts
type InboxShellProps = {
  mode: 'split' | 'splitDocked';
  list: ReactNode;
  detail: ReactNode;
  panel: ReactNode | null; // null when no conversation is selected
  panelOpen: boolean;
  onTogglePanel(): void;
};
```

- States: panel open, panel closed, no panel (no selection).
- A11y: panes labelled "Conversations", "Conversation", "Customer details".
- Acceptance: at `splitDocked` the panel renders beside the thread only when open; closed renders no panel element. Toggling does not remount the thread (scroll and composer state kept). At `split` the panel renders as an overlay drawer. Escape closes it on web.

### 3.2 InboxTabs (`components/list/inboxTabs.tsx`)

```ts
type InboxTabsProps = {
  value: InboxTab; // 'all' | 'unread' | 'needs_action' | 'resolved'
  counts: InboxCounts | undefined;
  onChange(tab: InboxTab): void;
};
```

- Four fixed tabs in this order: All, Unread, Needs Action, Resolved (D10; AGENTS.md §7). Tabs overlap; they are views, not a partition.
- States: counts loading shows a skeleton chip with no number. Counts failure shows no number and a retry on the list error state. Counts are never computed from loaded rows (doc 05 §3.14 #1 rejected).
- A11y: container `tablist`; tabs `tab` with `selected`; the name includes the count when known, for example "Unread, 24 conversations". Web arrow keys move selection with roving focus (platform file; VERIFY RN Web `onKeyDown`, FE-S5). Hit area at least 44 pt.
- Acceptance: a tab change requests the list with `tab` only (no client predicate). Counts come from `GET …/inbox/counts`. Chip numbers are capped at "99+".

### 3.3 InboxSearchInput (`components/list/inboxSearchInput.tsx`)

```ts
type InboxSearchInputProps = {
  value: string;
  onChangeText(q: string): void; // debounced into the list query key
  activeFilterCount: number;
  onOpenFilters(): void;
};
```

- Input label "Search conversations". Debounce `SEARCH_DEBOUNCE_MS` (constant, 300). Input trimmed. Maximum 100 characters on the client (proposal; server limit not documented). A "Clear search" control appears when non-empty.
- The filter button label is "Filters" with the count when filters are active ("Filters, 2 active").
- Acceptance: an empty `q` returns the unfiltered tab. A non-empty `q` keeps the active tab. Search runs over name, handle and preview only (doc 05 §4.8; message-content search is P1).

### 3.4 InboxFilterSheet (`components/list/inboxFilterSheet.tsx`)

```ts
type InboxListFilters = {
  channelId?: string;
  from?: string;
  to?: string;
  assigneeId?: string;
  label?: string;
  priority?: Priority;
};
type InboxFilterSheetProps = {
  visible: boolean;
  value: InboxListFilters;
  onApply(next: InboxListFilters): void;
  onReset(): void;
  onClose(): void;
};
```

- P0 controls: Channel and Date range (`from`, `to`, in workspace timezone; proposal). Assignee, labels and priority are P1 and render only when the capability is enabled. The query parameters already exist (doc 11 §6.4).
- Container: `BottomSheet` in `stack`, `Modal` dialog in `split` and wider.
- States: loading channels; no channels (channel filter hidden).
- A11y: focus moves to the sheet title on open and returns to the Filters button on close. Escape closes on web.
- Acceptance: applying a filter resets the list to the first page. Reset clears only secondary filters, not the tab.

### 3.5 ConversationList (`components/list/conversationList.tsx`)

```ts
type ConversationListProps = {
  tab: InboxTab;
  q: string;
  filters: InboxListFilters;
  selectedId: string | null;
  onSelect(conversationId: string): void;
};
```

- Data: `useConversations({ tab, q, filters })` (§4.2), an infinite query on the keyset cursor (`limit` default 30, doc 11 §6.4).
- Virtualisation: `FlatList` (FE-D7). `keyExtractor` is `item.id`. Rows use `minHeight` (A11Y-12). Tuning values (`initialNumToRender`, `windowSize`, `removeClippedSubviews` on Android) are set in FE-S4 [I].
- Pull-to-refresh on native (`RefreshControl`). On web, data refreshes on focus, online and an explicit retry control (§4.7).
- End reached (within `END_REACHED_THRESHOLD`) calls `fetchNextPage` when `hasNextPage` is true and no fetch is in flight.
- States: loading (six skeleton rows); empty for the tab (copy from §10); no results for search or filters, with "Clear filters"; error with inline message and Retry that keeps the last rows visible.
- Acceptance: no duplicate `id`s after paging or refetch. The selected row remains selected after a refetch. Memory is bounded with `maxPages` (VERIFY TanStack 5 option). Returning from the thread in `stack` keeps the scroll offset (the list stays mounted).

### 3.6 ConversationRow (`components/list/conversationRow.tsx`, memoised)

```ts
type ConversationRowProps = { item: InboxConversationListItem; selected: boolean; onPress(): void };
```

- Layout: avatar 40 px with initials fallback from `customer.displayName`. There is no presence dot (AGENTS.md §7). Line 1: name (bold when `hasUnread`), channel glyph beside the name (18a §1C), time right in workspace timezone. Line 2: one-line preview with ellipsis. Preview is kind-aware: "Photo", "Video", "Voice message", "Document", "Location", "Contact", "Unsupported message", or the template name (18a §3).
- Unread count at the right, capped "99+". Hidden at 0. Needs-action marker: an icon with a text label (`needsAction`).
- Selected: `accentSubtle` background with an `accent` border (18a §1C).
- A11y label: "{name}, {channel label}, {time}, {n} unread messages, needs action, last message: {preview}". The badge is "3 unread messages" (18a §6). `accessibilityState.selected` reflects selection.
- Acceptance: the badge is hidden at 0 and shows "99+" above 99. Re-render count does not grow when unrelated rows change (test TA-04).

### 3.7 ChatHeader (`components/thread/chatHeader.tsx`)

```ts
type ChatHeaderProps = {
  conversation: InboxConversationDetail;
  mode: InboxLayoutMode;
  canCreateOrder: boolean; // derived from the role matrix (doc 19) and callbacks presence
  canManageStatus: boolean;
  onOpenCustomer(): void;
  onBack?(): void; // stack mode only
  callbacks: InboxCommerceCallbacks;
};
```

- Content: avatar with channel badge; name; sub-line "{channel label} • {handle}" (handle omitted when null). The sub-line never shows a phone for an Instagram identity (D16).
- Primary actions: "Create Order" (tonal, cart icon; only when the callback is supplied and the role allows). Resolve or Reopen (label from status: resolved shows "Reopen", otherwise "Resolve").
- More (⋯) menu, P0 items only: "Mark as unread"; "Flag as Needs Action" or "Remove Needs Action flag". Mute, block, snooze, assign, priority are absent (AGENTS.md §7; D21). "Flag as Needs Action" is hidden, not disabled, unless the status is open or pending and the conversation is not snoozed (D9: `needs_action` requires both). "Remove Needs Action flag" shows when `needsAction` is true. Resolve clears the row's `needsAction` optimistically, matching the rule that resolve clears the manual flag (doc 10 D9).
- Resolve and Reopen update optimistically with rollback (§4.4). A failure shows a toast, never silence (doc 05 §3.15 #2 rejected).
- A11y: icon-only controls carry labels ("More conversation actions"). The name is a button in `stack` mode.
- Acceptance: menu items match permissions. Long names truncate on one line.

### 3.8 MessageList (`components/thread/messageList.tsx`)

```ts
type MessageListProps = {
  conversationId: string;
  readCursor: { lastReadAt: string | null; firstUnreadMessageId: string | null }; // CR-FE-07
  callbacks: InboxCommerceCallbacks;
};
```

- Data: `useTimeline(conversationId)` infinite, newest first, keyset `{ t, id }` (doc 11 §7.3). Pure functions in `format/messageGrouping.ts` turn `TimelineItem[]` into rows: message, event, date separator, unread divider and group flags. These are unit tested (TA-05).
- Inverted `FlatList`. `onEndReached` loads older pages. Scroll position is preserved when older pages arrive (`maintainVisibleContentPosition`, VERIFY RN Web).
- Date separators: "Today", "Yesterday", "MMM d", or "MMM d, yyyy" for other years, in workspace timezone (18a §3). Uses `Intl` (VERIFY Hermes `timeZone` support).
- Grouping: consecutive rows with the same direction and kind family, less than `GROUP_GAP_MS` (60 s, proposal OQ-FE-08) apart form one group. Chatwoot's minute-bucket rule split 10:00:59 from 10:01:01 (doc 05 §3.6), so it is replaced.
- Unread divider "New messages" before the first incoming row with `sentAt > lastReadAt`. On open the list scrolls to the divider if present, else to the bottom (doc 05 §3.6; research note 09).
- New messages while scrolled up (offset above `SCROLL_BOTTOM_THRESHOLD_PX`) show a "New messages" pill with a count. Tapping scrolls to the bottom. There is no auto-scroll while reading history.
- States: loading skeleton; empty ("No messages yet"); error with Retry; older-page spinner at the top only while loading.
- A11y: list label "Messages". Incoming messages are announced only when the user is at the bottom, throttled (VERIFY `AccessibilityInfo.announceForAccessibility`). The pill is a button, "3 new messages".
- Acceptance: no duplicate message ids. A pending bubble reconciles by `clientMessageId` (§4.5). Private notes appear only in the staff thread. Realtime upserts do not move the scroll position while the user reads history.

### 3.9 Message bubbles (`components/thread/bubbles/*`)

One component per row kind. Rendering rules come from D23 and doc 11 §6.3.

| Row (kind / source)         | Component                   | Rules                                                                                                                                                        | Accessible text               |
| --------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| `text`, incoming            | `TextBubble`                | Neutral surface. Plain text only (no HTML, no markdown in P0). URLs are tappable. Caption timestamp.                                                         | "Customer, 10:12 AM: {text}"  |
| `text`, outgoing            | `TextBubble` (outgoing)     | `accentSubtle` tint. Delivery tick (§3.9a).                                                                                                                  | "You, 10:18 AM, sent: {text}" |
| Private note (`isPrivate`)  | `PrivateNoteBubble`         | `privateNote` tint, dashed `privateNoteBorder`, lock icon, label "Private note · not sent to customer". No ticks.                                            | "Private note from {sender}"  |
| `media`, image              | `ImageBubble`               | Signed URL from `GET …/attachments/:id/url`, fetched when rendered. Tap opens a viewer (lightbox on web; full-screen `Modal` native). Caption text if any.   | "Image from customer"         |
| `media`, video, audio, file | `FileBubble`                | File name and size with an "Open" action (`Linking.openURL` with the signed URL, VERIFY). Playback is P1 unless `expo-audio`/`expo-video` are approved (§6). | "Video from customer, open"   |
| `copyStatus` (inside media) | —                           | `pending`: skeleton "Loading media". `failed`: "Media unavailable" with Retry. `expired`: "Media expired" (Instagram CDN).                                   | —                             |
| `template` (outgoing)       | `TemplateBubble`            | Template name and rendered body. Label "Template", distinct from quick replies (AGENTS.md §7).                                                               | "Template {name}, sent"       |
| `location`                  | `LocationBubble`            | "Location shared" plus any text label. "Open in Maps" only when coordinates are provided (VERIFY).                                                           | "Location shared"             |
| `contact_card`              | `ContactCardBubble`         | Name and phone as text.                                                                                                                                      | "Contact card: {name}"        |
| `unsupported`               | `UnsupportedBubble`         | "Unsupported message" placeholder (D23).                                                                                                                     | "Unsupported message"         |
| Story or share (Instagram)  | `LabelledPlaceholderBubble` | "Story reply", "Story mention" or "Shared post", with a link where Chatwoot exposes one (D23).                                                               | "{label}"                     |
| `activity` (system)         | `ActivityLine`              | Centred muted line, no bubble.                                                                                                                               | "{text}"                      |
| Failed outbound             | Inside `TextBubble`         | Error line from the safe error copy (§3.9b). "Retry" button.                                                                                                 | "Failed to send. Retry"       |

**§3.9a DeliveryTicks.** `deliveryTickFor(channelType, status)` is a pure function in `deliveryTicks.tsx`. Pending shows a clock. Failed shows an alert icon. WhatsApp: sent shows a single check, delivered and read show a double check (read uses the accent). Instagram: any non-failed status shows a single check, "sent only" (D23). Incoming, private and activity rows show nothing. Accessible names: "Sending", "Sent", "Delivered", "Read", "Failed". Changing the verified Instagram policy means changing this one function.

**§3.9b Error copy.** `inboxErrors.ts` maps codes to fixed copy. Examples: `provider_unavailable` "Messaging is temporarily unavailable."; `provider_rejected` "The channel rejected this message."; `rate_limited` "Too many messages. Try again shortly."; `internal_error` "Could not send. Try again." Raw provider text is never shown (doc 11 §6.5, §7.6).

### 3.10 TimelineEventCard / OrderDraftCard (`components/thread/timelineEventCard.tsx`)

```ts
type TimelineEventCardProps = {
  event: Extract<TimelineItem, { kind: 'event' }>;
  callbacks: Pick<InboxCommerceCallbacks, 'onOpenOrder'>;
};
```

- `TimelineItem` is the doc 11 §6.6 union (`kind: 'message' | 'event'`). The event branch's fields are named by CR-FE-04. The card is staff-only.
- Layout: a `Card` centred at about 80% of the thread width, not a bubble. Label "Order draft · Internal, not sent to customer". Summary: order number, item lines (name, variant, quantity), total in INR, order status chip (New, Confirmed, … Returned, AGENTS.md §8). "View order" calls `onOpenOrder`.
- Never: ticks, a sender avatar, "sent" copy, or the outgoing bubble colour.
- Acceptance: the event never creates or implies a customer message. Money uses `formatMoney` on integer minor units (no arithmetic beyond formatting). The card updates when a later event or refetch arrives (§4.6).

### 3.11 Composer (`components/composer/composer.tsx`)

```ts
type ComposerProps = {
  conversationId: string;
  channel: InboxChannel; // maxTextLength, attachmentLimits (CR-FE-09)
  window: WindowInfo; // state, expiresAt (D11)
  mode: 'reply' | 'note'; // ComposerMode, local
  onOpenTemplatePicker(): void;
};
```

- **Mode control.** Segmented "Reply | Private note". Note mode uses the `privateNote` surface and the label "Private note — not sent to customer". Note mode is allowed when the window is closed, because private notes never reach the channel (AGENTS.md §7; D4).
- **Input.** `composerInput.web.tsx`: Enter sends, Shift+Enter inserts a newline, paste and drop of files (validated against channel limits). `composerInput.native.tsx`: return inserts a newline, the send button sends, and `KeyboardAvoidingView` keeps the input visible (§7).
- **Length.** `channel.maxTextLength` (CR-FE-09). A counter appears within `COMPOSER_COUNTER_THRESHOLD` of the limit. Send is disabled over the limit. Initial values from Chatwoot's table (doc 05 §3.13) need confirmation against Meta at kickoff (D24).
- **Attachments.** The paperclip ("Attach file") opens a menu: "Photo" (`expo-image-picker`, VERIFY) and "Document" (`expo-document-picker`, VERIFY). The tray shows chips with per-item status: uploading (progress), failed (Retry), too large, unsupported type. Removal label "Remove {name}". The client pre-check mirrors `channel.attachmentLimits`. The server is authoritative (D13). Voice recording is P1 and absent (OQ-FE-10).
- **Quick replies.** The lightning control ("Quick replies") and a `/` at the start of the text open `QuickReplySheet` (§3.12). Selecting inserts the body and does not send.
- **Templates.** When `window.state` is `expired` on WhatsApp, the composer body is replaced by "Send approved template" (opens §3.13). On Instagram it shows the explanation and no action (§3.14).
- **Emoji.** No emoji button in P0. The OS keyboard provides emoji (OQ-FE-05).
- **Product share.** Hidden until the products module ships (OQ-FE-07). No fake control (AGENTS.md §6).
- **Send.** `useSendMessage` (§4.4, §4.5). On acceptance the composer clears. Pre-outbox errors restore the text and attachments with an inline error. Ambiguous errors create a failed bubble that keeps the text.
- **Drafts.** `useDraft(workspaceId, conversationId)` restores text on mount and saves it debounced by `DRAFT_SAVE_DEBOUNCE_MS`. Accepted send clears it. Failure never clears it. Attachments are not persisted (OQ-FE-12).
- **Typing indicator.** None (D23).
- States: empty (send disabled), typing, over limit, sending (composer enabled, bubble pending), channel unavailable (§3.15), window expired (§3.14), attachment error.
- A11y: input "Message", or "Private note" in note mode. Send "Send message" or "Send private note". Disabled reasons go in the accessibility hint.
- Acceptance: text survives route changes and app backgrounding. When the window is expired on Instagram, free-form send is absent (not only disabled). Note mode works when the window is expired. Instagram sends text only while the window is open.

### 3.12 QuickReplySheet (`components/composer/quickReplySheet.tsx`)

```ts
type QuickReplySheetProps = {
  visible: boolean;
  query: string;
  onSelect(body: string): void;
  onClose(): void;
};
```

- Data: `useQuickReplies(workspaceId)` (5-minute stale time, §4.2). Filtering is client-side over the loaded list, because the endpoint is unpaginated (doc 05 §4.1; D17).
- States: loading skeleton; empty ("No quick replies yet"; management is Settings, P1); no results.
- A11y: each item is a button named by its short code, with the preview as the hint.
- Acceptance: selecting an item inserts text and keeps focus in the composer. Nothing sends automatically. Variables are expanded server-side at send (D17; OQ-FE-06). Chatwoot Liquid is never relied on.

### 3.13 TemplatePicker (`components/composer/templatePicker.tsx`, WhatsApp, window expired)

```ts
type TemplatePickerProps = {
  visible: boolean;
  channelId: string;
  conversationId: string;
  onSent(): void;
  onClose(): void;
};
```

- Data: `useTemplates(workspaceId, channelId)`. The server returns APPROVED templates in the conversation's language only (CR-FE-09).
- Flow: list, then select, then params form built from `WhatsAppTemplate.variables` (React Hook Form and Zod resolver, VERIFY `@hookform/resolvers` against zod 4, doc 06 Q19), then preview, then Send through `useSendMessage` with a `template` input.
- Errors: `template_params_invalid` maps to field errors. `template_not_approved` refetches the list with a message. `window_expired` closes the sheet with a message, because the window state changed.
- States: loading; empty ("No approved templates for this language"); error with Retry.
- A11y: each template is a button with its name and category. Form labels and errors use `role="alert"`.
- Acceptance: only APPROVED templates appear (D17). Send is impossible until params are valid. A sent template appears as an outgoing `TemplateBubble` (pending, then sent).

### 3.14 WindowBanner (`components/states/windowBanner.tsx`)

```ts
type WindowBannerProps = { window: WindowInfo; channelType: ChannelType; onSendTemplate(): void };
```

- States from `WindowInfo.state` (D11): `open` shows nothing. `closing_soon` shows an info banner with the server's `expiresAt` in workspace time. `expired` on WhatsApp shows a warning and a "Send approved template" action. `expired` on Instagram shows an explanation with no action. `not_applicable` shows nothing.
- Clock rule: the client never switches to `expired` from local time. At `expiresAt` a timer refetches the conversation detail (§4.6). Until the server reports `expired`, the composer stays as it is. The server applies the safety margin (`INBOX_WINDOW_SAFETY_MARGIN_SECONDS`, doc 11 §6.10).
- A11y: `role="alert"` fires on state change only, not on every render.
- Acceptance: WhatsApp `expired` shows the template action. Instagram `expired` shows none. `closing_soon` shows the time. No test relies on `Date.now()` alone.

### 3.15 ChannelStatusBanner (`components/states/channelStatusBanner.tsx`)

```ts
type ChannelStatusBannerProps = {
  channel: InboxChannel | null;
  role: MemberRole;
  onReconnect(): void;
  onRetryHealth(): void;
};
```

- States from `ChannelStatus` (doc 11 §6.3): `connected` shows nothing. `connecting` shows an info banner. `reauthorization_required` shows a warning with "Reconnect" for owner or admin, and "Ask an owner or admin to reconnect" for agents. `disconnected` shows a danger banner with "Reconnect". `error` shows a danger banner with "Retry" and only safe `status_reason` copy. Engine unavailable (`provider_unavailable`) shows "Messaging is temporarily unavailable. Your draft is saved."
- Acceptance: while the status is not `connected`, the composer shows the reason and send returns `channel_disconnected`. The banner updates on `inbox.channel.status_changed` (§4.6).

### 3.16 CustomerPanel and CustomerProfileModal (`components/customer/`)

```ts
type CustomerPanelProps = {
  conversationId: string;
  customer: CustomerSummary | null; // null = not linked yet
  role: MemberRole;
  callbacks: InboxCommerceCallbacks;
  onClose(): void;
};
```

- Data: `useCustomerSummary` runs only when linked (§4.2). `CustomerProfileModal` is the full-screen `Modal` on `stack`. The overlay drawer on `split` uses the same content.
- Sections in 18a order (§1E): (1) header with avatar, name, "Customer since {Mon YYYY}" when known, channel and handle. (2) Contact rows for phone, email and address, each with a copy control ("Copy phone number"). Missing fields are hidden in read mode. An "Add" action appears where the role allows it. (3) Stats: Orders (count), Total spent (INR from paise), Customer since. Zero state "No orders yet". No outstanding-balance field (AGENTS.md §6, §8). (4) Tags as removable chips ("Remove tag {name}") and an "Add tag" input with suggestions (CR-FE-02). (5) Recent orders, up to three rows with number, status chip, date and amount. A row opens `onOpenOrder`. "View all orders" calls `onViewAllOrders(customerId)`. (6) Internal notes with author, timestamp and an "Internal note" label. "Add note" is an inline text area. Edit and delete follow the role matrix (OQ-FE-11). (7) Footer "Open customer profile" calls `onOpenCustomerProfile(customerId)`.
- Assignment is absent in P0 (P1).
- States: loading skeleton per section; error per section with Retry; not linked shows "Customer details not linked yet" and "Add customer details" (CR-FE-02); permission-hidden sections are omitted with no disabled stubs.
- A11y: section headings use the `header` role. Copy and remove controls carry labels. The notes list is labelled "Internal notes".
- Acceptance: no balance field anywhere. Tag add and remove are optimistic with rollback and show an error if rejected. A note appears only after server confirmation [proposal]. An Instagram-only identity shows no phone unless a seller entered one (D16).

### 3.17 EmptyInbox and ConnectChannelCTA (`components/states/`)

- No channel connected: owner or admin sees cards "Connect Instagram" and "Connect WhatsApp". WhatsApp opens the Embedded Signup page. Instagram opens an auth session (§7). Both call `POST …/channels/{type}/connect` (doc 11 §6.4). Agents see "Ask an owner or admin to connect Instagram or WhatsApp."
- Channel connected, no conversations: "No conversations yet", plus the channel status line.
- Provisioning in progress: "Setting up messaging…" with a retry (`provisioningState`, CR-FE-09).
- Acceptance: no placeholder channel data. Connect actions appear only for roles allowed by doc 11 §7.2 (owner and admin).

### 3.18 NoConversationSelected (`screens/noConversationSelected.tsx`)

- Detail-pane placeholder in split modes: "Select a conversation to see messages." No call to action and no illustration (AGENTS.md §6). Region label "No conversation selected".
- Acceptance: renders only in split modes and requests no conversation or timeline data.

### 3.19 DividerHandle (`@repo/ui`) and customer-panel toggle

Specified with its primitive in §5.4 and behaviour in §2.3. The toggle is a labelled button, so no icon-only control lacks a name.

- Acceptance: the labelled button reports its expanded state, works by mouse, keyboard and touch, and persists the preference (AC-FE-03).

### 3.20 FloatingBottomNav (`@repo/ui` primitive, mobile only)

```ts
type FloatingBottomNavProps = {
  items: Array<{ key: string; label: string; icon: IconName; badgeCount?: number }>; // only built modules
  activeKey: string;
  onSelect(key: string): void;
};
```

- A rounded pill (`radius.full`) floating above the safe-area inset, on the lavender background. Labels are visible. The active item uses `accent`. A badge appears only from a real count (the Inbox unread count), hidden at 0.
- A11y: `tablist` with `tab` items (VERIFY on RN Web). Each item has a label.
- Acceptance: renders only the items it is given. The route or FND layer supplies built modules only.

---

## 4. Data layer

### 4.1 Query keys (doc 11 §6.8; the attachment row is CR-FE-15)

| Key                                                           | Purpose                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| `['inbox','conversations', workspaceId, { tab, q, filters }]` | List, infinite                                                        |
| `['inbox','counts', workspaceId]`                             | Tab and nav counts                                                    |
| `['inbox','conversation', workspaceId, conversationId]`       | Detail                                                                |
| `['inbox','timeline', workspaceId, conversationId]`           | Messages and events, infinite                                         |
| `['inbox','channels', workspaceId]`                           | Channels and status                                                   |
| `['inbox','templates', workspaceId, channelId]`               | Approved templates                                                    |
| `['inbox','quickReplies', workspaceId]`                       | Quick replies                                                         |
| `['customers','summary', workspaceId, customerId]`            | Customer panel (linked customers only; CR-FE-03)                      |
| `['inbox','attachmentUrl', workspaceId, attachmentId]`        | Signed download URL for a media bubble (not in doc 11 §6.8; CR-FE-15) |

**Invariant:** `workspaceId` is always at index 2. Logout and workspace switch use this to remove other workspaces' data (§4.7). Test TA-10 asserts it for every key. Keys are built in `constants.ts`, not inline.

### 4.2 Hooks

| Hook                 | Key               | Fetch (doc 11 §6.4)                                 | Stale time                                          | Notes                                                                                                                                     |
| -------------------- | ----------------- | --------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `useConversations`   | conversations     | `GET …/conversations` (cursor)                      | 30 s                                                | Infinite. `maxPages` bounds memory (VERIFY). `placeholderData` keeps the previous tab's rows while the new tab loads (VERIFY TanStack 5). |
| `useInboxCounts`     | counts            | `GET …/counts`                                      | 15 s                                                | Also refetched on `inbox.counts.changed`.                                                                                                 |
| `useConversation`    | conversation      | `GET …/conversations/:id`                           | 30 s                                                | Must include `readCursor` (CR-FE-07).                                                                                                     |
| `useTimeline`        | timeline          | `GET …/conversations/:id/timeline` (cursor)         | 0                                                   | Infinite, newest first. Realtime plus focus refetch of page 1.                                                                            |
| `useChannels`        | channels          | `GET …/channels`                                    | 60 s                                                | Status mirror only (D4).                                                                                                                  |
| `useTemplates`       | templates         | `GET …/channels/:id/templates`                      | 5 min                                               | APPROVED only, language filtered (CR-FE-09).                                                                                              |
| `useQuickReplies`    | quickReplies      | `GET …/quick-replies`                               | 5 min                                               | Matches the short TTL in D17.                                                                                                             |
| `useCustomerSummary` | customers/summary | `GET …/conversations/:id/customer`                  | 60 s                                                | Enabled only when `customer` is linked.                                                                                                   |
| `useAttachmentUrl`   | attachmentUrl     | `GET …/attachments/:attachmentId/url` (doc 11 §6.4) | Below the server URL TTL (VERIFY the TTL); CR-FE-15 | Enabled when a media bubble renders. A cached URL is never used after its expiry.                                                         |
| `useDraft`           | (local store)     | none                                                | —                                                   | §4.8.                                                                                                                                     |
| `useInboxRealtime`   | (none)            | Subscription                                        | —                                                   | §4.6. Mounted once per workspace session.                                                                                                 |

### 4.3 Hono RPC client and errors

```ts
// packages/api-client (FND-06): createApiClient(baseUrl, { fetch?, getAccessToken })
const client = hc<AppType>(baseUrl, {
  headers: async () => ({ Authorization: `Bearer ${await getAccessToken()}` }), // evaluated per request; hono types.d.ts:51
});

// packages/inbox/src/api/inboxApi.ts
client.workspaces[':workspaceId'].inbox.conversations.$get({
  param: { workspaceId },
  query: params,
});
```

- `workspaceId` comes from the active workspace context set by `(workspace)/_layout.tsx`. Never from typed or URL input, except as a route param the server verifies.
- Non-2xx responses go through `toApiError` (`packages/api-client/src/errors.ts:20-29`). `inboxErrors.ts` maps `ApiError.code` to a UI state. Errors are never cached as data.

| Code (doc 11 §6.5)                                                   | UI state                                                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `unauthorized`                                                       | Refresh the session once, then sign-in                                                    |
| `forbidden`                                                          | Inline permission state                                                                   |
| `workspace_not_found`, `conversation_not_found`, `channel_not_found` | "This conversation is no longer available." Back action. No detail about other workspaces |
| `validation_failed`                                                  | Inline field errors                                                                       |
| `window_expired`                                                     | Refetch detail; `WindowBanner`                                                            |
| `channel_disconnected`                                               | `ChannelStatusBanner`; send restores the draft                                            |
| `template_not_approved`, `template_params_invalid`                   | Template picker message or field error                                                    |
| `attachment_too_large`, `attachment_type_unsupported`                | Error on that tray item                                                                   |
| `rate_limited`                                                       | Toast "Too many requests. Try again shortly."                                             |
| `provider_unavailable`, `provider_rejected`                          | Banner, or failed bubble for sends                                                        |
| `duplicate_client_message`                                           | Success (§4.5)                                                                            |
| `internal_error`, unknown                                            | Generic error with Retry                                                                  |

### 4.4 Mutations, optimistic rules and retry

| Hook                       | Endpoint                                                             | Optimistic                                                                                                                                       | Rollback and cache rules                                                                                    | Retry                                  |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `useSendMessage`           | `POST …/messages`                                                    | Pending bubble in the timeline (not server state)                                                                                                | Lifecycle in §4.5. On settle, invalidate timeline page 1 and the list                                       | **None**                               |
| `useRetryMessage`          | `POST …/messages/:id/retry`                                          | Bubble returns to pending                                                                                                                        | Explicit user action only (D14)                                                                             | None                                   |
| `useMarkRead`              | `POST …/read`                                                        | Row `hasUnread` false and `unreadCount` 0. `counts.unread` drops by 1 only if the row had `hasUnread`                                            | Restore the previous row and counts on error                                                                | None; idempotent, may be repeated      |
| `useMarkUnread`            | `POST …/unread`                                                      | Row `hasUnread` true                                                                                                                             | Restore on error                                                                                            | None                                   |
| `useSetStatus`             | `POST …/status`                                                      | Row status                                                                                                                                       | Invalidate list (tab membership changes) and counts. Restore and toast on error                             | None                                   |
| `useSetNeedsAction`        | `PUT …/needs-action`                                                 | Row flag                                                                                                                                         | Restore on error                                                                                            | None                                   |
| `useUploadAttachment`      | `POST …/attachments/uploads`, then upload to the returned signed URL | Tray item only: `uploading` with progress (VERIFY: `fetch` has no upload progress; use XHR upload progress on native and RN Web). No cache write | Failure marks the tray item `failed`. The attachment id goes into `SendMessageInput.attachments` (CR-FE-15) | None automatic; tray Retry is explicit |
| `useConnectChannel`        | `POST …/channels/{type}/connect`, `…/whatsapp/complete`              | None                                                                                                                                             | Invalidate channels on success. Opens the Embedded Signup page or auth session                              | None                                   |
| `useTemplateSend`          | `useSendMessage` with a template                                     | As send                                                                                                                                          | As send                                                                                                     | None                                   |
| Customer tag add or remove | Customer routes (CR-FE-02)                                           | Yes                                                                                                                                              | Restore and show error                                                                                      | None                                   |
| Customer note create       | Customer routes (CR-FE-02)                                           | No; waits for server                                                                                                                             | Show after confirmation                                                                                     | None                                   |

**Mark-read trigger (doc 11 F3).** `useMarkRead` fires when a thread opens and when a new incoming message arrives while the user is at the bottom of the open thread (§3.8). Background list and realtime updates never fire it. After Mark as unread, the client suppresses its own auto-read for that conversation until the user leaves and reopens the thread, so the mark is not undone at once. CR-FE-07 asks the server to honour the same rule (`forced_unread`).

Non-idempotent operations never auto-retry (AGENTS.md §5). Queries retry once, except after 4xx responses other than 429 (§4.7).

### 4.5 Send lifecycle (FE-D5)

```text
Tap Send
  -> bubble { clientMessageId, status: pending } added to the timeline cache (text, attachments or template)
  -> POST …/messages { clientMessageId, text | attachments | template }
     2xx / 202 SendMessageResult      -> replace the bubble with the server message; clear the composer
     duplicate_client_message         -> same as 2xx (idempotent replay)
     pre-outbox error (table below)   -> remove the bubble; restore text and attachments; inline error
     ambiguous or post-outbox error   -> bubble stays, status failed, safe error copy; text kept in the bubble
Retry (explicit only)
  -> if the bubble has a messageId: POST …/messages/:messageId/retry
  -> else: re-POST the same clientMessageId (server replays the original result, D14)
Reconciliation
  -> a server message with the same clientMessageId replaces the pending bubble (InboxMessage.clientMessageId, CR-FE-06)
  -> a realtime upsert with the same clientMessageId merges, never duplicates
```

| Class                    | Codes (HTTP)                                                                                                                                                                                                                                                                             | Bubble                                 | Composer                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------- |
| Pre-outbox, guaranteed   | `validation_failed` (422), `window_expired` (409), `channel_disconnected` (409), `template_not_approved` and `template_params_invalid` (422), `attachment_too_large` (413), `attachment_type_unsupported` (415), `forbidden` (403), `unauthorized` (401), `conversation_not_found` (404) | No                                     | Text and attachments restored |
| Ambiguous or post-outbox | Network error, timeout, `provider_unavailable` (502/503), `provider_rejected` (422, engine refused after the outbox row), `internal_error` (500)                                                                                                                                         | Failed bubble                          | Text kept in bubble           |
| Idempotent replay        | `duplicate_client_message`                                                                                                                                                                                                                                                               | Merged as success                      | Cleared                       |
| Unclear                  | `rate_limited` (429)                                                                                                                                                                                                                                                                     | Failed bubble, conservative (CR-FE-12) | Text kept in bubble           |

Rule: when unsure, keep the text visible in a failed bubble. A silently cleared composer risks losing the draft. Restoring an ambiguous failure to the composer risks a duplicate send.

Restoring text after a pre-outbox error never overwrites text typed since the send. If the composer already holds new text, the restored text goes above it, separated by a newline, and restored attachments join the existing tray. Neither is lost.

### 4.6 Realtime (`useInboxRealtime`, `realtime/`)

- Subscribes to `workspace:{workspaceId}:inbox` through the `@repo/supabase` realtime helper (private channel; RLS per doc 11 §6.7). Mounted once per workspace session in the app shell, so counts update everywhere.
- Hints only. History always comes from REST (AGENTS.md §5).

| Event (doc 11 §6.7)                                           | Cache action                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inbox.message.upserted {conversationId, messageId, version}` | If the timeline is cached and its copy of `messageId` is missing or has a lower `version`, refetch page 1. Invalidate active list queries. Compare with the message's own cached version (CR-FE-06), never the conversation version: a new message arrives at `version` 1, so a conversation-version check would drop it [I] |
| `inbox.conversation.upserted {conversationId, version}`       | Ignored when `version` is not newer than the cached row. Otherwise invalidate the detail and active list                                                                                                                                                                                                                     |
| `inbox.conversation.read {conversationId, memberId}`          | When `memberId` is the current member: patch the row to read. Invalidate counts                                                                                                                                                                                                                                              |
| `inbox.counts.changed {}`                                     | Invalidate `['inbox','counts', ws]`                                                                                                                                                                                                                                                                                          |
| `inbox.channel.status_changed {channelId, status}`            | Invalidate `['inbox','channels', ws]`; update the banner                                                                                                                                                                                                                                                                     |

- Bursts are coalesced per key over `REALTIME_COALESCE_MS` (250 ms). Dedupe is by id.
- A changed message on an older page is not refetched live. Reopening the thread refetches the loaded pages (stale time 0, §4.2) [I].
- Reconnect, focus and online refetch the active list page 1, the open thread page 1, the detail and counts.
- While the channel is not `SUBSCRIBED`, a fallback poll runs every `INBOX_FALLBACK_POLL_INTERVAL_MS` (20 s) while the app is active (doc 11 §8: 15–30 s).
- Timeline-event inserts (order draft card) need a hint from the server (CR-FE-05). Until then, the card appears on the next refetch.

### 4.7 Lifecycle wiring (app shell, `apps/expo/src/providers/`)

- Focus: native `AppState` change calls `focusManager.setFocused(state === 'active')`. Web reads `document.visibilityState` inside an effect, never at module scope (§1.5).
- Online: `onlineManager.setEventListener` driven by `expo-network` or `@react-native-community/netinfo` (neither installed; VERIFY). Web can use `window` online and offline events inside an effect.
- Retry: queries retry once, except after 4xx responses other than 429. The current global `retry: 1` applies to all errors (`queryProvider.tsx:8`) and changes in FND-06. Mutations keep `retry: false`.
- Stale times follow §4.2. The global default stays 30 s.
- Logout: `queryClient.clear()` and drafts and preferences reset. Workspace switch: `removeQueries` for keys whose index 2 is not the new workspace, and reset drafts and preferences (§4.1 invariant).

### 4.8 Drafts and local preferences (FE-D6)

- `drafts/draftStore.ts`: `createDraftStore(adapter)` returns `get`, `set`, `clear` and `subscribe` for `(workspaceId, conversationId)`. Components read it through `useSyncExternalStore` (available since React 18; VERIFY the installed React pin, doc 06 §3.3). There is no Zustand. AGENTS.md §5 allows small local stores. This is one module with no copy of server data, so Zustand is not justified.
- `drafts/storageAdapter.ts`: returns AsyncStorage on native (VERIFY), `localStorage` on web (guarded), or an in-memory map for tests and SSR. Constructed on first use, never at module scope.
- Keys: `inbox.draft.v1:{workspaceId}:{conversationId}` and `inbox.prefs.v1:{workspaceId}:customerPanel`. The version segment lets the format change later.
- Cleared on accepted send, logout and workspace switch. Never cleared on failure.

---

## 5. Design system delta

### 5.1 Token additions (names, usage and contrast; values need design sign-off)

Values are not derived from mockup pixels (AGENTS.md §9). Every light token needs a dark counterpart. Light and dark key sets must stay identical (`packages/theme/src/colors.ts`; the parity test in `packages/theme/__tests__/theme.test.ts` must be checked, VERIFY).

| New token                                            | Usage                                                         | Contrast requirement                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `accent`                                             | Send button, selected states, primary actions                 | `onAccent` text at 4.5:1 or better                                         |
| `onAccent`                                           | Text and icons on `accent`                                    | 4.5:1                                                                      |
| `accentSubtle`                                       | Selected row, outgoing bubble, tonal Create Order             | Text on it at 4.5:1 or better                                              |
| `accentStrong`                                       | Accent text on surfaces (selected tab label, links)           | 4.5:1 on `surface`                                                         |
| `lavenderBackground`                                 | Mobile shell background behind the floating nav               | Text on it at 4.5:1 or better                                              |
| `privateNote` · `privateNoteBorder`                  | Private note bubble and its boundary                          | Text 4.5:1; border 3:1 against adjacent colour                             |
| `noteSurface`                                        | Customer internal-note card (18a shows a yellow tint)         | Text 4.5:1                                                                 |
| `unreadBadge` · `onUnreadBadge`                      | Unread count badge                                            | 4.5:1 for numerals                                                         |
| `channelInstagram` · `channelWhatsApp` · `onChannel` | Channel badge fill and glyph colour                           | Glyph 3:1 against fill. The channel name is always in the accessible label |
| `overlay`                                            | Modal and sheet scrim                                         | Not a text surface                                                         |
| `focusRing`                                          | Web focus outline (rename or change of `focus`)               | 3:1 against `surface` and `background`                                     |
| `inputBorder`                                        | Text input boundary (rename or change of `border` for inputs) | 3:1 against `surface` (WCAG 1.4.11)                                        |

### 5.2 Known contrast failures (FND-08)

From doc 06 §5.5 (computed from `colors.ts` values; arithmetic [V]):

- Light `focus` `#818CF8`: 2.98:1 on `surface` and 2.79:1 on `background`. Fails 3:1.
- Light `border` `#DCE1EA`: 1.31:1 on `surface`. Fails for input boundaries.
- Dark `border` `#303849`: 1.47:1 on `surface`. Fails for input boundaries.
- Dark `focus` `#C7D2FE` passes (12.76:1 on `background`).

Values are set by design sign-off (OQ-FE-15). Nothing in this spec fixes a hex value.

### 5.3 Dark mode

`userInterfaceStyle: 'automatic'` (`app.config.ts:63`) and `adaptiveThemes: true` (`apps/expo/src/theme/unistyles.ts:22`) follow the system setting. P0 supports both and has no in-app toggle; that belongs to Settings (P1). QA checks both themes for every new screen.

### 5.4 New primitives in `@repo/ui` (API sketches)

| Primitive           | API sketch                                                                                                                           | Notes                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `Avatar`            | `{ name: string; imageUrl?: string \| null; size?: 'sm' \| 'md' \| 'lg' }`                                                           | Initials fallback. No presence prop. Image via `expo-image` (VERIFY)                                     |
| `ChannelBadge`      | `{ type: ChannelType; size?: 'sm' \| 'md' }`                                                                                         | Glyph with an accessible label                                                                           |
| `Badge`             | `{ count: number; max?: number /* 99 */; tone?: 'accent' \| 'neutral' }`                                                             | Renders "99+"; renders nothing at 0                                                                      |
| `Segmented`         | `{ items: Array<{ key: string; label: string; count?: number }>; value: string; onChange(key: string); accessibilityLabel: string }` | `tablist` semantics; roving focus on web                                                                 |
| `SearchInput`       | `{ value; onChangeText; onClear?; placeholder; accessibilityLabel }`                                                                 | Clear button labelled                                                                                    |
| `IconButton`        | `{ icon: IconName; label: string /* required */; onPress; variant?; size? }`                                                         | Required label (typed). 44 pt hit area                                                                   |
| `Menu`              | `{ open: boolean; items: Array<{ key; label; onPress; destructive?; disabled? }>; onClose }`                                         | Popover on web; list in a `BottomSheet` on native                                                        |
| `Modal`             | `{ visible; title; onClose; children; footer? }`                                                                                     | Focus moves in and returns; Escape on web; Android back closes                                           |
| `BottomSheet`       | `{ visible; onClose; children }`                                                                                                     | Built on RN `Modal` and `Animated` first (no dependency). `@gorhom/bottom-sheet` only if needed (VERIFY) |
| `Skeleton`          | `{ width; height; radius? }` plus `SkeletonRow`                                                                                      | Reduced-motion aware (A11Y-13)                                                                           |
| `EmptyState`        | `{ title; description?; action?: { label; onPress } }`                                                                               |                                                                                                          |
| `Banner`            | `{ tone: 'info' \| 'warning' \| 'danger' \| 'success'; title?; message; action?; role? }`                                            | Inline. Toast via `ToastProvider` in the app shell                                                       |
| `Toast`             | `{ message; tone; onDismiss }`                                                                                                       | Used through the provider                                                                                |
| `DividerHandle`     | `{ expanded: boolean; side: 'divider' \| 'edge'; onToggle; expandedLabel; collapsedLabel }`                                          | §2.3                                                                                                     |
| `ListRow`           | `{ leading?; title; subtitle?; trailing?; selected?; onPress; minHeight? }`                                                          | Used by list rows and customer rows                                                                      |
| `PaneLayout`        | `{ children; direction: 'row' }`                                                                                                     | View-based. Not `Screen`, which is a `ScrollView` (`screen.tsx:17`)                                      |
| `Chip`              | `{ label; onRemove?; removeLabel? }`                                                                                                 | Tags and active filters                                                                                  |
| `FloatingBottomNav` | §3.20                                                                                                                                | Mobile shell                                                                                             |

### 5.5 Existing primitive gaps

- `Button` `sm` is 40 px tall (`button.tsx:17-21`), below the 44 pt target. Inbox uses `md` (48) or the FND-08 change.
- `Screen` is a `ScrollView` (`screen.tsx:5,17`). It cannot host split panes or virtual lists. Use `PaneLayout` and `FlatList`.
- `Pressable` pressed opacity 0.72 (`pressable.tsx:21`) is an acceptable pressed state. Hover states are added on web (§7).
- `Text` accepts `variant` (`text.tsx:7-11`) and `allowFontScaling` defaults to true. Primitives forward `testID` through `...props`. No `testID` is used in the source yet (doc 06 §4.5). Inbox code sets test ids on every interactive control.
- `FormField` sets `accessibilityRole="alert"` on errors (`formField.tsx:22`), which the forms here reuse.

### 5.6 Icon strategy

One icon family, chosen in FND-08. Candidates: `lucide-react-native` with `react-native-svg`, or `@expo/vector-icons` (VERIFY both against SDK ~57, RN 0.86 and RN Web). Neither icon set is installed. Icon names needed: `chevronLeft`, `chevronRight`, `paperclip`, `image`, `zap`, `send`, `check`, `checkCheck`, `clock`, `alertCircle`, `lock`, `moreHorizontal`, `copy`, `phone`, `mail`, `mapPin`, `tag`, `x`, `search`, `slidersHorizontal`, `shoppingCart`, `refresh`, `messageCircle`, `flag`. Every icon-only control has a required `label`.

### 5.7 Typography and spacing

- Use `theme.typography` variants only, never raw sizes. Header name: `title`. Row name: `label`. Bubble text: `body`. Timestamps and meta: `caption` (`mutedText` passes 4.5:1, doc 06 §5.5). `display` and `heading` are unused in P0 inbox.
- Gutters `space.md` (16) and `space.sm` (8). Row padding `space.md`. Avatars `radius.full`. Cards `radius.lg` (22). Inputs and buttons `radius.md` (14). Bubbles `radius.lg`. Shadows only on the floating nav and drawers (`shadows.md`).

### 5.8 Unistyles usage (FE-D4)

- `useUnistyles()` returns `{ theme, rt }` (`core/useUnistyles.d.ts`). Components read colours and spacing from `theme`, and breakpoints from `rt.breakpoint`.
- Keep the repo's inline style arrays (`button.tsx:43-58`). `StyleSheet.create((theme, rt) => …)` exists in 3.3.0 (`StyleSheet/index.d.ts:32`), but adopting it is not required for P0.
- If `StyleSheet.create` is adopted in `@repo/inbox`, first add the package to the babel `autoProcessImports` and `autoProcessPaths` lists (`babel.config.js:4-5`). VERIFY in the Unistyles 3.3 docs.
- Tests use `react-native-unistyles/mocks` (`jest.config.cjs:5`).

---

## 6. Dependency candidates

Every candidate requires: **VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding.** Prefer what is installed. AGENTS.md §10 requires maintenance, security and release evidence before any addition.

| Need                          | Option                                                              | Installed               | Decision                      | Notes                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------- | ----------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Virtual list                  | RN `FlatList`                                                       | Core                    | **Use (P0)**                  | Core API. `inverted`, `maintainVisibleContentPosition` (RN Web behaviour to verify)                                                                                  |
| Virtual list at scale         | `@shopify/flash-list`                                               | No                      | Only if FE-S4 fails           | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding (inverted lists, RN Web)                                                                    |
| Images                        | `expo-image`                                                        | No                      | Candidate (avatars, media)    | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding                                                                                             |
| Photo and document picker     | `expo-image-picker`, `expo-document-picker`                         | No                      | Candidate (P0 attachments)    | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding (permission strings in app config)                                                          |
| Audio and video playback      | `expo-audio`, `expo-video`                                          | No                      | P1 (P0 uses an "Open" action) | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding (`expo-av` status: doc 08 §9.2)                                                             |
| Keyboard avoidance            | RN `KeyboardAvoidingView`, `Keyboard`                               | Core                    | **Use first**                 | Core API. `react-native-keyboard-controller` only if keyboard tests fail on device (FE-S4); VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding |
| Bottom sheet                  | Own, on RN `Modal` plus Animated                                    | Core                    | **Own first**                 | `@gorhom/bottom-sheet` only if needed; VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding (reanimated 4.5)                                     |
| Gestures                      | `react-native-gesture-handler` ~2.32                                | Yes                     | Not needed in P0              | Divider toggle is a tap                                                                                                                                              |
| Network status                | `expo-network` or `@react-native-community/netinfo`                 | No                      | Pick one                      | Feeds `onlineManager`. VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding                                                                      |
| Local storage (drafts, prefs) | `@react-native-async-storage/async-storage`                         | No                      | Candidate                     | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding. Web uses `localStorage` through the adapter                                                |
| Supabase                      | `@supabase/supabase-js` plus a session storage adapter              | No (CLI only)           | Required by FND-03            | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding (URL polyfill, session storage, realtime transport)                                         |
| Icons                         | `lucide-react-native` + `react-native-svg`, or `@expo/vector-icons` | No                      | Pick one (FND-08)             | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding                                                                                             |
| Clipboard                     | `expo-clipboard`                                                    | No                      | Candidate (copy controls)     | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding. Web uses `navigator.clipboard`                                                             |
| `clientMessageId`             | `expo-crypto` `randomUUID`, or `uuid`                               | No                      | Candidate                     | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding. Must be unique per send                                                                    |
| Forms                         | `react-hook-form`, `zod`, `@hookform/resolvers`                     | In `packages/auth` only | Reuse, hoist to shared        | Resolver with zod 4 to verify (doc 06 Q19). VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding                                                 |
| Dates and money               | `Intl` (no dependency)                                              | Runtime                 | **Use**                       | Hermes `timeZone` support to verify on device                                                                                                                        |
| Emoji picker                  | None                                                                | —                       | Not in P0 (OQ-FE-05)          | Any picker must be non-DOM                                                                                                                                           |
| Haptics                       | `expo-haptics`                                                      | No                      | Optional (P1)                 | VERIFY compatibility with installed Expo SDK ~57 / RN 0.86 before adding                                                                                             |
| Client state                  | None (no Zustand)                                                   | —                       | Rejected for P0               | §4.8                                                                                                                                                                 |
| Query persistence             | None                                                                | —                       | Not in P0                     | Offline drafts use the storage adapter                                                                                                                               |

---

## 7. Platform notes and parity

### 7.1 Web (narrow and desktop)

- **Hover.** Rows and buttons get a hover state through RN Web hover events (VERIFY). No affordance is hover-only.
- **Focus.** `focusRing` outline on `:focus-visible` (VERIFY RN Web) (A11Y-07).
- **Keyboard order.** List, header, thread, composer, divider handle, panel. Arrow keys move within tabs and list (roving focus, FE-S5). Enter opens a row or sends. Shift+Enter inserts a newline. Escape closes sheets, dialogs and drawers. The Chatwoot Alt-key shortcut set is rejected for P0 (doc 05 §3.10; OQ-FE-24).
- **Drag and drop, paste.** Files can be dropped on the thread or pasted into the composer. This is an enhancement; the attach control is the parity path.
- **Scroll restoration.** The list offset lives in the layout provider, so narrow-web back navigation restores it (VERIFY expo-router web history).
- **Static export.** §1.5 rules. Routes pre-render the skeleton only.
- **HTML shell.** `+html.tsx` imports the theme for SSR and sets `lang="en"` (`apps/expo/src/app/+html.tsx:1,8`). Keep both.

### 7.2 Native (iOS and Android)

- **Safe areas.** `react-native-safe-area-context` (installed, ~5.7) for headers, the floating nav and the composer.
- **Keyboard.** The composer stays above the keyboard. The list keeps its position. Test on iOS and Android. Edge-to-edge is installed (`react-native-edge-to-edge` 1.8.2, `apps/expo/package.json:41`), and doc 08 flags it as unmaintained. Doc 06 Q17 tracks it.
- **Haptics.** Optional, P1.
- **Permissions.** Photo library for pickers (`expo-image-picker`), with app-config strings (VERIFY). Documents need none. Microphone is P1.
- **Channel connect return.** WhatsApp Embedded Signup and Instagram OAuth return through an auth session that comes back to the app scheme. The scheme is still the template value (`app.config.ts:17,62`). CR-FE-10.
- **Orientation.** Portrait lock (OQ-FE-02).

### 7.3 Parity statement

All P0 capabilities exist on web and native: the four tabs and counts, search and secondary filters, the thread, text and media send, private notes, WhatsApp templates in an expired window, resolve and reopen, mark unread, the Needs Action flag, the customer panel (read, tags, notes), channel connect and reconnect, and Create Order through the callback. Differences are placement (stack, split or docked), input affordances (web keyboard, drag and drop, which have touch equivalents), and how the panel is presented (docked, drawer or full screen). Any capability that cannot be shared is listed in Open questions.

---

## 8. States matrix

`S` shows a state. `—` not applicable. Components are the columns.

| State (18a §4)                                       | List                    | Thread                        | Composer                           | Panel                    | Shell or banner                       |
| ---------------------------------------------------- | ----------------------- | ----------------------------- | ---------------------------------- | ------------------------ | ------------------------------------- |
| Loading                                              | S (skeleton rows)       | S (skeleton messages)         | —                                  | S (section skeletons)    | Counts skeleton in tabs               |
| Empty, no channel                                    | S (EmptyInbox)          | —                             | —                                  | —                        | S (connect CTA, or agent note)        |
| Empty, no conversations                              | S                       | —                             | —                                  | —                        | —                                     |
| No results (search or filter)                        | S (Clear filters)       | —                             | —                                  | —                        | —                                     |
| No conversation selected (split)                     | —                       | S (NoConversationSelected)    | —                                  | —                        | —                                     |
| Channel disconnected or reauth                       | —                       | —                             | S (reason, send disabled)          | —                        | S (ChannelStatusBanner)               |
| Window expired, WhatsApp                             | —                       | —                             | S (template action)                | —                        | S (WindowBanner)                      |
| Window expired, Instagram                            | —                       | —                             | S (explanation, no free-form send) | —                        | S (WindowBanner)                      |
| Template picker and params                           | —                       | —                             | S (sheet)                          | —                        | —                                     |
| Failed send, retry, draft kept                       | —                       | S (failed bubble)             | S (text kept on ambiguous failure) | —                        | —                                     |
| Offline or network error                             | S (error, Retry)        | S (error, Retry)              | S (draft kept)                     | S                        | S (online indicator via manager)      |
| Permission error                                     | S (inline)              | S (inline)                    | S (send hidden)                    | S (sections omitted)     | —                                     |
| Attachment uploading, failed, too large, unsupported | —                       | —                             | S (tray item)                      | —                        | —                                     |
| Unsupported inbound message                          | —                       | S (UnsupportedBubble)         | —                                  | —                        | —                                     |
| Private-note mode                                    | —                       | S (PrivateNoteBubble)         | S (note mode)                      | —                        | —                                     |
| Customer not linked                                  | —                       | —                             | —                                  | S (Add customer details) | —                                     |
| Panel open or closed                                 | —                       | —                             | —                                  | S (handle, §2.3)         | —                                     |
| Long text or name                                    | S (one-line truncation) | S (wraps)                     | —                                  | S (truncates)            | —                                     |
| Very long thread                                     | —                       | S (paging, new-messages pill) | —                                  | —                        | —                                     |
| Realtime down                                        | —                       | —                             | —                                  | —                        | S (fallback polling, no banner, §4.6) |

---

## 9. Accessibility checklist

| ID      | Requirement                                                                                               | Verified in   |
| ------- | --------------------------------------------------------------------------------------------------------- | ------------- |
| A11Y-01 | Targets: 44 pt goal on native; at least 24 CSS px on web (WCAG 2.2 2.5.8)                                 | TA-12         |
| A11Y-02 | Icon-only controls require a `label` (typed)                                                              | TA-12         |
| A11Y-03 | Tabs: `tablist` and `tab`, selected state, counts in the name                                             | TA-02         |
| A11Y-04 | Unread badges announced ("3 unread messages")                                                             | TA-04         |
| A11Y-05 | Divider handle: labelled button with expanded state and focus                                             | TA-01         |
| A11Y-06 | Rows: button role, composed label, selected state                                                         | TA-03         |
| A11Y-07 | Visible focus ring at 3:1 or better (web)                                                                 | TA-12         |
| A11Y-08 | Text 4.5:1, non-text 3:1, in both themes                                                                  | TA-12 with §5 |
| A11Y-09 | Colour is never the only signal (needs action, failed, private note, unread, channel)                     | TA-06         |
| A11Y-10 | Modal, sheet and drawer: focus moves in and returns; Escape (web); Android back                           | TA-01         |
| A11Y-11 | Banners use `role="alert"` on state change only. New messages announced only at the bottom, throttled     | TA-08, TA-05  |
| A11Y-12 | 200% text: names truncate; rows use `minHeight`, not fixed height (FE-S4 may require a change)            | TA-03         |
| A11Y-13 | Skeleton shimmer and animations respect reduced motion (VERIFY `AccessibilityInfo.isReduceMotionEnabled`) | TA-12         |
| A11Y-14 | Document language set (`+html.tsx:8`)                                                                     | TA-11         |
| A11Y-15 | No gesture-only action (no swipe-to-resolve in P0)                                                        | TA-12         |
| A11Y-16 | Composer never hidden by keyboard or home indicator                                                       | Maestro M-02  |
| A11Y-17 | Copy controls announce "Copied" through a live region                                                     | TA-09         |

---

## 10. Copy and i18n

No i18n library is installed, and no i18n rule exists in SellerDesk's AGENTS.md. Options:

| Option                            | What                                                                                                                 | Verdict                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A. Typed English strings module   | `inboxStrings` object in `constants.ts`, all copy referenced by key; `Intl` for number, currency and date formatting | **Recommended now**                                                                     |
| B. `i18next` with `react-i18next` | Resource files and a provider                                                                                        | Defer. Add a dependency only at the first non-English requirement. VERIFY compatibility |
| C. `expo-localization`            | Locale detection only, for formatting                                                                                | Later, with B. VERIFY                                                                   |

Rules for option A: no bare strings in JSX; product name from one constant ("SellerDesk", not a template value); currency is INR with `Intl` `en-IN`; dates use workspace timezone (CR-FE-08); machine values such as `ConversationStatus` and `ChannelType` are never shown raw. Decision: OQ-FE-13.

---

## 11. Performance rules

| Metric                           | Target                                                                                                    | Basis                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Tab switch with cached rows      | First paint within 100 ms, no spinner                                                                     | Proposal [NR]                   |
| Thread open with cached timeline | First paint within 300 ms on a mid-tier Android device                                                    | Proposal [NR]; measure in FE-S4 |
| Tap Send to pending bubble       | Next frame                                                                                                | Proposal [NR]                   |
| Realtime hint to visible update  | p95 within 1 s of server commit, excluding network time                                                   | Proposal; doc 16                |
| Memory                           | At most `maxPages` list pages (proposal 10 × 30 rows); at most 20 timeline pages                          | Proposal [NR]                   |
| Bundle                           | No baseline exists. Record the web export size in CI before and after; set a budget from that measurement | [NR]                            |

Rules:

- `React.memo` on `ConversationRow`, bubbles and timeline rows, with stable keys and `useCallback` handlers.
- Split contexts so that composer typing, panel state and filters do not re-render the list.
- Derive timeline rows in `useMemo` from query data. Grouping is pure and tested.
- Coalesce realtime bursts (250 ms). Refetch page 1 only, not every loaded page.
- Keep composer text in local state inside `Composer`. Write the draft store on a debounce.
- Images use `expo-image` caching (VERIFY). Signed URLs are cached shorter than their expiry (the expiry is a server value; VERIFY).

---

## 12. Testing

**Location.** Component and logic tests live in `packages/inbox/__tests__/`, mirroring `src/` (AGENTS.md §3). Route adapters are tested from `apps/expo/__tests__/app/inbox/` with `expo-router/testing-library` (the package ships it, `expo-router/package.json:65-66`; VERIFY), because `src/app/**` is excluded from coverage (`apps/expo/jest.config.cjs:15`).

**Coverage.** Pure modules (`format/`, `drafts/`, `realtime/`, `api/inboxErrors.ts`) target 90% lines. Component tests cover states. The inbox package needs its own jest config and setup, mirroring `packages/ui` (VERIFY).

| ID    | Area                     | Key cases                                                                                                                                                                                                                                                                                                                   | Type                |
| ----- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| TA-01 | Shell and breakpoints    | Mode selection; an unknown breakpoint renders the skeleton (`pending`), never a navigator (§1.5); handle toggles; persisted preference; no icon rail                                                                                                                                                                        | RNTL, unit          |
| TA-02 | Tabs, search, filters    | Tab to query params; accessible count names; debounce; filter resets page                                                                                                                                                                                                                                                   | RNTL, mocked client |
| TA-03 | List                     | Keyset paging; dedupe; selection kept; error keeps rows; empty and no-results                                                                                                                                                                                                                                               | RNTL                |
| TA-04 | Row and header           | "99+"; needs-action label; More menu permissions; "Flag" hidden when resolved or snoozed; no mute, block or snooze; mark-read not re-fired after Mark as unread; re-render count                                                                                                                                            | RNTL                |
| TA-05 | Thread logic             | Date separators in timezone; grouping gap; unread divider; scroll rules; pill                                                                                                                                                                                                                                               | Unit                |
| TA-06 | Bubbles and ticks        | Each `MessageKind`; `deliveryTickFor` including Instagram sent-only; private note; timeline event has no tick                                                                                                                                                                                                               | Unit, RNTL          |
| TA-07 | Composer and send        | Modes; Enter on web; draft persistence; pre- and post-outbox split (§4.5); retry paths; `clientMessageId` dedupe; no double send                                                                                                                                                                                            | RNTL, mocked client |
| TA-08 | Window and channel       | WhatsApp vs Instagram expired; `closing_soon`; timer refetch; channel copy                                                                                                                                                                                                                                                  | RNTL, fake timers   |
| TA-09 | Customer panel           | Sections; zero states; no balance; tag rollback; note waits for server; copy announcement                                                                                                                                                                                                                                   | RNTL                |
| TA-10 | Data layer               | Key shape (workspace at index 2); version rules: a new message (`version` 1, not cached) triggers a refetch, a message event at a version the cache already holds is ignored, a conversation event at or below the cached version is ignored; coalescing; focus and online refetch; clear on logout and switch; error table | Unit                |
| TA-11 | Platform and static      | Modules import in node without `window`, storage or `navigator`; `expo export --platform web` in CI                                                                                                                                                                                                                         | Unit, CI            |
| TA-12 | Parity and accessibility | Every P0 action reachable by keyboard on web and touch on native; labels by role and name; checklist §9                                                                                                                                                                                                                     | RNTL                |

**Native E2E (Maestro).** `apps/expo/.maestro/smoke.yml` asserts template text (doc 06 §4.5; R7), so it is replaced. Flows:

- M-01 Empty state with no channel (role-dependent CTA).
- M-02 Open a thread, send text, see pending then sent.
- M-03 Tabs show counts and filter the list.
- M-04 Offline send, then explicit retry, with no duplicate.
- M-05 Expired WhatsApp window, then approved template send.
- M-06 Mobile full-screen profile: add and remove a tag.
- M-07 Resolve, reopen and mark unread.
- M-08 Create Order callback with a stub route.

**Web E2E.** Not in the P0 gate. Proposal: a small Playwright suite for the desktop layout (docked panel toggle, narrow stack, keyboard order). It is a new dev dependency that needs approval under AGENTS.md §10 (OQ-FE-17).

**Test data.** Fixtures live only in tests (AGENTS.md §9). The app contains no sample customers or conversations.

---

## 13. Chatwoot UX checklist disposition

Source: doc 05 §3.14 (28 behaviours). **Accepted** = adopted as is. **Modified** = adopted with a SellerDesk change. **Rejected** = not in P0.

| #   | Chatwoot behaviour                                                    | Disposition   | SellerDesk treatment                                                                                                   |
| --- | --------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | Tabs filter the loaded list client-side                               | Rejected      | Server tab queries and counts (D10)                                                                                    |
| 2   | Status filter defaults to open; open, resolved, pending, snoozed, all | Modified      | Status is not a tab. Resolve and Reopen live in the header (AGENTS.md §7)                                              |
| 3   | Twelve sort options, persisted                                        | Rejected (P0) | One order: `last_message_at desc, id desc` (D10)                                                                       |
| 4   | Pages of 25; load next within 100 px                                  | Modified      | Keyset pages of 30; end-reached trigger                                                                                |
| 5   | Applying a filter replaces the list and resets to page 1              | Accepted      | §3.4                                                                                                                   |
| 6   | Folders saved, edited and deleted                                     | Rejected (P0) | Native saved views are P1 (D10)                                                                                        |
| 7   | Unread bold and badge (uncapped on the card)                          | Modified      | Badge from `unreadCount`, capped "99+"; unread independent of status (D8)                                              |
| 8   | Messages marked read after 4 s                                        | Modified      | Read written on open and when new messages arrive at the bottom; local count updated at once (doc 05 C2; §4.4 trigger) |
| 9   | Open scrolls to first unread, else bottom                             | Accepted      | §3.8                                                                                                                   |
| 10  | Top scroll loads older messages and keeps position                    | Accepted      | Inverted list, keyset                                                                                                  |
| 11  | Pending bubble with clock, then sent or failed                        | Accepted      | §4.5 with outbox semantics                                                                                             |
| 12  | Retry only for external errors, within one day                        | Modified      | Explicit retry for any failed send (D14). No client time limit                                                         |
| 13  | Ticks depend on channel                                               | Modified      | D23: WhatsApp from provider; Instagram sent-only (§3.9a)                                                               |
| 14  | Same sender and same minute groups                                    | Modified      | 60 s gap (OQ-FE-08)                                                                                                    |
| 15  | Avatars on agent side only                                            | Modified      | No per-bubble avatars in P0; the header names the customer                                                             |
| 16  | Private notes: lock, no tick, distinct colour                         | Accepted      | §3.9; distinct tokens and labels                                                                                       |
| 17  | Reply preview scrolls to original; highlight 1 s                      | Rejected (P0) | Reply-to is P1 (D23; doc 11 §6.4)                                                                                      |
| 18  | Typing sent and remote typing shown                                   | Rejected      | Not exposed (D23)                                                                                                      |
| 19  | Drafts saved per conversation in LocalStorage                         | Accepted      | §4.8 with a storage adapter; attachments excluded                                                                      |
| 20  | Undefined variables trigger confirmation                              | Modified      | OQ-FE-09                                                                                                               |
| 21  | WhatsApp, Instagram and TikTok multi-message sends confirm            | Modified      | OQ-FE-09                                                                                                               |
| 22  | Enter sends or inserts newline, per user setting                      | Modified      | Web: Enter sends. Native: newline with send button. No setting in P0                                                   |
| 23  | Pasted files attach only if the channel allows the type               | Accepted      | §3.11 web paste, validated                                                                                             |
| 24  | Over-limit files rejected (40 MB setting, capped by channel)          | Modified      | Per-channel limits from the server (CR-FE-09)                                                                          |
| 25  | Bot handoff banner and alert window                                   | Rejected      | No bots in MVP (D9 bot rule)                                                                                           |
| 26  | Contact history walk and reading mode                                 | Rejected (P0) | Candidate only; not in AGENTS.md                                                                                       |
| 27  | Sidebar static from 768 px; overlay below                             | Modified      | 3-pane at 1280 px; drawer overlays; divider handle (AGENTS.md §7)                                                      |
| 28  | Contact panel drag-reorder and remembered sections                    | Modified      | Fixed section order (18a); only the panel open state is remembered                                                     |

---

## 14. Create Order integration contract

```ts
type CreateOrderFromConversation = {
  conversationId: string;
  customerId: string | null;
  customerDisplayName: string;
};

type InboxCommerceCallbacks = {
  onCreateOrder(input: CreateOrderFromConversation): void; // route pushes the orders workflow
  onOpenOrder(orderId: string): void;
  onViewAllOrders(customerId: string): void;
  onOpenCustomerProfile(customerId: string): void;
};
```

- **Owner.** The orders package owns the workflow (AGENTS.md §8). `@repo/inbox` only calls the callback. The route adapter supplies it, for example `router.push({ pathname: '/orders/new', params: { conversationId, customerId } })`. Until that route exists, the Create Order control is hidden (no fake capability).
- **Null customer.** `customerId` may be null. The orders workflow prompts for customer details, because manual creation is supported (AGENTS.md §8).
- **Writing the card.** The orders module creates the order on the server. It then writes a `conversation_timeline_events` row through the inbox service (doc 11 §9). No inbox to orders import.
- **Showing the card.** The timeline event triggers a hint (CR-FE-05). The client refetches the timeline page 1. `TimelineEventCard` renders `order_draft_created` with the order summary and "View order" (§3.10).
- **No message is sent.** The card is internal. Nothing goes to the customer, and no ticks are shown (AGENTS.md §8).
- **Confirmation.** After success the user returns to the thread with a toast "Order draft created" and a link. Failure stays in the orders workflow, which keeps its own draft. The inbox writes no timeline event on failure.
- **Ordering.** The inbox waits for server confirmation before showing anything (AGENTS.md §5).

---

## 15. Acceptance criteria

| ID       | Criterion                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| AC-FE-01 | Only the three inbox route files exist under `inbox/`. No `.web` or `.native` route files in `src/app/`. Typed routes compile. |
| AC-FE-02 | Layout modes verified at phone (390×844), iPad portrait (834×1194), 1024×768 and 1440×900 web. [NR]                            |
| AC-FE-03 | Divider handle toggles by mouse, keyboard and touch. Preference persists. No icon rail.                                        |
| AC-FE-04 | Four tabs only. Counts come from the server. Unread is independent of status.                                                  |
| AC-FE-05 | Send follows §4.5. No duplicate after retry. Drafts survive pre-outbox errors and ambiguous failures.                          |
| AC-FE-06 | WhatsApp expired shows approved templates only. Instagram expired shows an explanation only. No client clock decides state.    |
| AC-FE-07 | Ticks come only from provider data (D23). Instagram shows sent-only.                                                           |
| AC-FE-08 | Private notes and timeline cards are visually and semantically distinct from customer messages and never imply a sent message. |
| AC-FE-09 | No fake data, presence dots, promo cards, bell, or balance. Unbuilt navigation items are absent.                               |
| AC-FE-10 | Every query key has `workspaceId` at index 2. Cache is cleared on logout and switch. Tests show no cross-workspace data.       |
| AC-FE-11 | No module-scope browser or storage access. `expo export --platform web` passes. [NR]                                           |
| AC-FE-12 | Every P0 capability exists on web and native (§7.3).                                                                           |
| AC-FE-13 | No dependency added without the VERIFY evidence in §6.                                                                         |
| AC-FE-14 | `@repo/inbox` passes lint and typecheck (`apps/expo` and `packages/*` scripts). [NR]                                           |

---

## Open questions

Each question lists the default this spec assumes until answered.

| ID       | Question                                                                                                             | Default in this spec                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| OQ-FE-01 | Three-pane threshold: 1280 (`xl`) or about 1200 (18a)? With an expanded sidebar, does the panel dock below ~1470 px? | `xl`; overlay below the fit limit (§2.1)                            |
| OQ-FE-02 | Allow iPad landscape and split on tablets, or keep the portrait lock?                                                | Portrait lock (`app.config.ts:60`)                                  |
| OQ-FE-03 | Collapsed desktop sidebar: hidden behind a toggle, or an icon rail?                                                  | Hidden behind a toggle (FND-09)                                     |
| OQ-FE-04 | Mobile nav items before other modules ship; hide the nav on the thread?                                              | Inbox only; nav hidden on thread                                    |
| OQ-FE-05 | Emoji picker, or the OS keyboard only?                                                                               | OS keyboard only                                                    |
| OQ-FE-06 | Quick-reply variables: expanded server-side at send, or previewed in the composer?                                   | Server-side at send (D17)                                           |
| OQ-FE-07 | Product share: visible when? Which message format (text link, media, or a new input)?                                | Hidden until products ship (CR-FE-11)                               |
| OQ-FE-08 | Grouping gap (60 s) and workspace timezone default (18a: Asia/Kolkata)?                                              | 60 s; `Asia/Kolkata` as the workspace setting default               |
| OQ-FE-09 | Confirmation prompts: keep for undefined variables and for multi-message sends?                                      | Keep for undefined variables only                                   |
| OQ-FE-10 | Attachment limits per channel. Is a voice-note placeholder shown in P0?                                              | Limits from the server (CR-FE-09). No voice placeholder             |
| OQ-FE-11 | Customer panel rights by role (edit, tags, notes, delete)?                                                           | Owner and admin edit; agents add notes and tags (doc 19 to confirm) |
| OQ-FE-12 | Native draft persistence: AsyncStorage, or in-memory only? Persist attachment drafts?                                | AsyncStorage; attachments not persisted                             |
| OQ-FE-13 | i18n: typed strings module, or an i18n library now?                                                                  | Typed strings module (§10)                                          |
| OQ-FE-14 | Dark mode: system only, or an in-app toggle?                                                                         | System only                                                         |
| OQ-FE-15 | Lavender and purple palette values, focus and border fixes (design sign-off; doc 06 Q14)                             | Token names only (§5.1); values pending                             |
| OQ-FE-16 | Web output `static` or `single` for the authenticated app (doc 06 Q13)?                                              | `static` with FE-S1                                                 |
| OQ-FE-17 | Playwright web suite in the P0 gate?                                                                                 | Not in the gate; proposed (§12)                                     |
| OQ-FE-18 | Confirm mute and block are not exposed (D21).                                                                        | Not exposed                                                         |
| OQ-FE-19 | Copy: expired-window and Instagram explanations; empty tabs ("All caught up").                                       | Placeholder copy in `inboxStrings`, pending review                  |
| OQ-FE-20 | Keep tab and filter state across app restarts or in URL params on web?                                               | Memory only in P0                                                   |
| OQ-FE-21 | Needs Action indicator: icon with text, or a reason label?                                                           | Icon with text; reason in the panel only                            |
| OQ-FE-22 | Markdown and link rendering in P0?                                                                                   | Plain text with tappable URLs                                       |
| OQ-FE-23 | Web keyboard scope: arrows, Enter, Escape and Shift+Enter only?                                                      | Yes (§7.1)                                                          |
| OQ-FE-24 | Rejected Chatwoot Alt-key shortcuts: confirm rejection.                                                              | Rejected for P0                                                     |
| OQ-FE-25 | Search length limit and minimum query length.                                                                        | 100 characters maximum; no minimum                                  |

## Contract change requests

| ID       | Proposal                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                                                                                                                                                           | Affected docs                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| CR-FE-01 | Record that Unistyles 3.3.0 has no `createStyleSheet`; the inbox uses `useUnistyles()` and `StyleSheet.create` where needed (§5.8).                                                                                                                                                                                                                  | The brief names `createStyleSheet`. The installed type exports do not include it (`StyleSheet/index.d.ts:32`).                                                                                                                   | 18 §0, §5.8; 10 D19 wording (no status change) |
| CR-FE-02 | Add customer routes to §6.4: `GET/PUT …/customers/:customerId`; `POST …/conversations/:conversationId/customer` (create or link); `POST` and `DELETE …/customers/:customerId/tags`; `GET …/customer-tags` (suggestions); `GET/POST/PATCH/DELETE …/customers/:customerId/notes`.                                                                      | The panel needs tags, notes, edit, and the "Add customer details" state. §6.4 has no route for them.                                                                                                                             | 11 §6.4; 14; 19; customers slice               |
| CR-FE-03 | Keep `['customers','summary', ws, customerId]` for linked customers only. `GET …/conversations/:id/customer` returns `CustomerSummary \| null`. An unlinked panel issues no query.                                                                                                                                                                   | `customer.id` is nullable in §6.6, so the key cannot be built for unlinked conversations.                                                                                                                                        | 11 §6.6, §6.8; 14                              |
| CR-FE-04 | Add `TimelineEventType` to §6.3 (for example `order_draft_created`, `invoice_shared`, `payment_recorded`). Name the event fields of `TimelineItem` (`eventType`, `occurredAt`, `summary`, `orderRef`, `status`).                                                                                                                                     | Needed for `TimelineEventCard`. Named in §6.2 only as examples.                                                                                                                                                                  | 11 §6.3, §6.6; 14; orders doc                  |
| CR-FE-05 | Require a realtime hint when a timeline event is inserted. Either bump `inbox.conversation.upserted` with a new version or add `inbox.timeline.upserted`.                                                                                                                                                                                            | §6.7 has no hint for timeline events, so the order draft card cannot appear live.                                                                                                                                                | 11 §6.7; 16                                    |
| CR-FE-06 | `InboxMessage` carries `version: number` (per-row version, doc 11 §6.1), `clientMessageId: string \| null` (echoed from `content_attributes.sellerdesk_client_message_id`, D14) and `deliveryError: { code } \| null` for failed outbound messages. `SendMessageResult` returns `{ messageId, clientMessageId, status }`.                            | Message realtime version check (§4.6), dedupe of optimistic sends, and safe failure copy. §6.6 names none of these fields.                                                                                                       | 11 §6.1, §6.6; 13; 14                          |
| CR-FE-07 | `InboxConversationDetail` includes `readCursor: { lastReadAt, firstUnreadMessageId }` and `forcedUnread: boolean`. `InboxConversationListItem` includes `needsActionReason: NeedsActionReason \| null`. `POST …/read` takes `source: 'open' \| 'arrival'`; `'arrival'` never clears `forced_unread`.                                                 | Unread divider; Needs Action label. Mark as unread must survive auto-read (§4.4; doc 11 F3). The enum exists in §6.3 but no DTO uses it.                                                                                         | 11 §6.6, F3; 15                                |
| CR-FE-08 | Add `timezone` (IANA) to the workspace DTO.                                                                                                                                                                                                                                                                                                          | Date separators and times need a workspace zone. 18a shows Asia/Kolkata.                                                                                                                                                         | 11 §6.6; 19; FND                               |
| CR-FE-09 | `InboxChannel` adds `maxTextLength`, `attachmentLimits: { maxBytes, kinds[] }`, and `provisioningState`. `WhatsAppTemplate` adds `language`, `status` (APPROVED only) and `variables: { index, example }[]`. The templates route takes `?language=`.                                                                                                 | Composer limits, attachment pre-checks, provisioning empty state and the template form.                                                                                                                                          | 11 §6.4, §6.6; 13; 14                          |
| CR-FE-10 | Name the app-side return path for the WhatsApp Embedded Signup page and the Instagram auth session (route or scheme callback). Name the Embedded Signup page itself as an Expo web route (D12, F4). It is a route file outside doc 11 §5, so §5 changes. Set the real app scheme (`app.config.ts:17,62` is a template value).                        | Channel connect needs a page and a return target. The current scheme is the template default.                                                                                                                                    | 11 §4 F4–F5, §5; 10 D12; 12; 17; 31            |
| CR-FE-11 | Define the product-share input: reuse `SendMessageInput` with text or media, or add an explicit `productShare` input.                                                                                                                                                                                                                                | §6.4 has no product share input.                                                                                                                                                                                                 | 11 §6.6; 14; products doc                      |
| CR-FE-12 | Define the status and body of a `duplicate_client_message` replay (200 or 409). State whether `rate_limited` on send happens before or after the outbox write.                                                                                                                                                                                       | §6.5 gives 200/409 without a rule. The client must know when a send is ambiguous (§4.5).                                                                                                                                         | 11 §6.5; 13; 14                                |
| CR-FE-13 | List `CustomerSummary` fields explicitly: `customerSince`, `totals { orderCount, totalSpentMinor, currency }`, and `recentOrders` (up to three; number, status, date, amount in minor units).                                                                                                                                                        | The panel binds these fields. §6.6 names only the DTO.                                                                                                                                                                           | 11 §6.6; 14; 19                                |
| CR-FE-14 | Add frontend spikes to doc 10 §5 by PR (AGENTS.md §10.6): FE-S1 static export and breakpoint hydration; FE-S2 navigator state across `[conversationId]` changes and resize; FE-S3 per-request token headers and refresh with Hono; FE-S4 inverted `FlatList` with 100+ rows on a mid-tier Android device; FE-S5 RN Web roving focus and `onKeyDown`. | These decide FE-D1, FE-D7 and §7. The register has no frontend spikes.                                                                                                                                                           | 10 §5; 18                                      |
| CR-FE-15 | Add `['inbox','attachmentUrl', workspaceId, attachmentId]` to §6.8, with a stale time below the server URL TTL. Define the upload response (signed URL, HTTP method, attachment id). `SendMessageInput.attachments` takes uploaded attachment ids from the same workspace and conversation channel.                                                  | Signed URLs are cached (§11), and the upload flow (§4.4) needs a defined response. Doc 11 §6.4 lists both attachment routes, but the upload route has one line (size and type validated) and no response shape. §6.8 has no key. | 11 §6.4, §6.8; 14                              |
