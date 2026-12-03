# 05 — Chatwoot dashboard and feature inventory

> **Status: ANALYSIS — derived from Chatwoot v4.20.2 @ 1d5c836c8f; nothing executed.**

This document records what Chatwoot's dashboard conversation experience (Part A) and the rest of its feature set (Part B) actually do, with file evidence, so SellerDesk can decide what to port, reimplement, consume through the API, or skip. Decision IDs (D1–D24) and spike IDs (S1–S18) refer to [10-architecture-decisions.md](10-architecture-decisions.md), which is authoritative. This document introduces no decisions.

**Checkout.** `/Users/p0m072g/Documents/chatwoot`, branch `develop`, HEAD `1d5c836c8f`. `node_modules` is not installed, so third-party package sources were not inspected.

## Contents

1. How to read this document
2. Corrections to the research notes
3. Part A — Dashboard conversation experience
   - 3.1 Component tree · 3.2 Layout and collapse · 3.3 Chat list, tabs, filters, search · 3.4 Vuex state design · 3.5 Realtime and reconnect · 3.6 Message rendering · 3.7 Composer · 3.8 Actions and contact sidebar · 3.9 Filters and client-side matching · 3.10 Keyboard, accessibility, responsive · 3.11 Portability table · 3.12 Web-only pieces · 3.13 Constants and i18n · 3.14 UX checklist (28 items) · 3.15 Gotchas
4. Part B — Feature inventory (§4.1–§4.18)
5. Summary table
6. What AGENTS.md requires that Chatwoot does not provide
7. Implications for SellerDesk

- Evidence index (appendix)

---

## 1. How to read this document

**Evidence tags**

| Tag                 | Meaning                                                                                                                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [V]                 | Checked in source during this pass; `path:line` given. Absence checks ("searched, not found in the cited scope") are also [V].                                                                                                                           |
| [I]                 | Inferred from code, or carried from research notes 09, 11 or 12 without being re-read in this pass. Not executed. Where a claim comes from a note or claim number, the text names it (for example "note 12 claim 8").                                    |
| [S#]                | Needs a runtime spike. S1–S18 are the register's spikes. [S] without a number marks a check the register does not yet list, such as a browser run of the dashboard against a seeded account or the live-report probe; the register owner assigns any ID. |
| [ENT — do not copy] | Code under `enterprise/`, or a feature that is enterprise-only. Commercially licensed.                                                                                                                                                                   |

**Edition labels.** OSS means present in `app/` and `lib/` without enterprise code. **[ENT — do not copy]** marks anything under `enterprise/`, which is commercially licensed. Some OSS classes are changed by `prepend_mod_with` overlays when `enterprise/` exists (`lib/chatwoot_app.rb:14-17`). That is noted where it applies.

**Licences.** The root `LICENSE` says content outside `enterprise/` is MIT Expat and third-party components keep their own licence (`LICENSE:5-8`). Any copied MIT code must carry that root notice. Source files carry no per-file licence headers [I].
`@chatwoot/utils` (`^0.0.58`, `package.json:44`) and `@chatwoot/pico-search` (`0.6.2`, `package.json:42`) are declared, but their source is absent from the checkout. **Their licence is NOT verified.** The plan reimplements the subset it uses. `@breezystack/lamejs` (`^1.2.7`, `package.json:37`) is third-party and was not licence-checked.

**Abbreviations.** "Note 09" is `tmp/sellerdesk-research/09-dashboard-frontend.md`; "note 11" is `tmp/sellerdesk-research/11-secondary-features.md`; "note 12" is the verification note.

---

## 2. Corrections to the research notes

Re-checking the notes against source changed the findings below. Where a correction conflicts with a note, this table wins.

| #   | Note claim                                                                                                   | Verified finding                                                                                                                                                                                                                                                                                                                                                                                                                               | Evidence                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Reply-to preview may not resolve for targets "more than about 100 messages away" (note 09 §3.4, §11 item 13) | The fetch is keyed on message id, not on position. The client requests `before = id+100` and `after = id-100`. The backend returns `id >= after AND id < before`. The target's own id always falls inside that range, so the distance concern does not hold. A null result is still possible for a target in another conversation, since the endpoint is conversation-scoped [I].                                                              | `components-next/message/MessageList.vue:96-98`; `app/finders/message_finder.rb:50-53`                                                   |
| C2  | Messages are "marked read after a 4000 ms timer" (note 09 §2.3, §10 item 8)                                  | The mark-read API call is immediate. Only the local unread-count commit waits 4,000 ms.                                                                                                                                                                                                                                                                                                                                                        | `store/modules/conversations/actions/messageReadActions.js:6-14`                                                                         |
| C3  | Files over 40 MB are rejected (note 09 §4.4, §10 item 24)                                                    | 40 MB is the default of the installation setting `MAXIMUM_FILE_UPLOAD_SIZE`. The effective limit is the smaller of that setting and the channel limit. Private notes use the installation value.                                                                                                                                                                                                                                               | `config/installation_config.yml:92-93`; `shared/helpers/FileHelper.js:4`; `dashboard/mixins/fileUploadMixin.js` (`maxSizeFor`)           |
| C4  | Unread badge caps at "9+" on the conversation card (note 09 §10 item 7)                                      | The card preview shows the raw `unreadCount` with no cap. The `9+` cap is in the thread header. The legacy `widgets/conversation/ConversationCard.vue` has no unread logic at all.                                                                                                                                                                                                                                                             | `components-next/Conversation/ConversationCard/CardMessagePreview.vue:52-56`; `components/widgets/conversation/MessagesView.vue:339-346` |
| C5  | `assignPriority` error handling not verified (note 09 §5.1, §12 item 8)                                      | Verified: empty catch.                                                                                                                                                                                                                                                                                                                                                                                                                         | `store/modules/conversations/actions.js:703-716`                                                                                         |
| C6  | Live report `pending` count is "always 0" (note 11 §7a, "likely defect")                                     | **Not confirmed.** The code chains `.open` and then `.pending` on one relation, which reads as an AND on status. But the existing spec expects `pending` to equal 1 for the same request shape. Static reading and the spec conflict. Do not file this as a defect until a probe runs [S].                                                                                                                                                     | `app/builders/v2/report_builder.rb:128-137`; `spec/controllers/api/v2/accounts/live_reports_controller_spec.rb:31,48`                    |
| C7  | Component paths in note 09                                                                                   | `ChatTypeTabs.vue` is at `dashboard/components/widgets/ChatTypeTabs.vue`, not `components/`. `faviconHelper.js` and `WindowVisibilityHelper.js` are under `dashboard/helper/AudioAlerts/`. `audioConversionUtils.js` and `webmOpusToOgg.js` (464 lines) are under `dashboard/components/widgets/WootWriter/utils/`. `components-next/message/constants.js` is under `dashboard/`. `INBOX_TYPES` is in `dashboard/helper/inbox.js` (252 lines). | file system, re-checked this pass                                                                                                        |
| C8  | "lamejs" (note 09 §4.3, §8.4)                                                                                | The package is `@breezystack/lamejs` `^1.2.7`.                                                                                                                                                                                                                                                                                                                                                                                                 | `package.json:37`; `WootWriter/utils/audioConversionUtils.js:1`                                                                          |
| C9  | Dependency versions omitted (note 09 §8)                                                                     | `@rails/actioncable` is pinned at `6.1.3` (relevant to native compatibility). Also `dompurify` `3.4.16` (`:77`), `wavesurfer.js` `7.8.6` (`:115`), `markdown-it` `^14.3.2` (`:88`), `json-logic-js` `^2.0.5` (`:85`), `virtua` `^0.48.6` (`:103`).                                                                                                                                                                                             | `package.json`                                                                                                                           |
| C10 | Date separators not mentioned                                                                                | None exist. Searches for date, today, startOf, isSameDay and separator components in the message components and `MessagesView.vue` found none.                                                                                                                                                                                                                                                                                                 | [V]                                                                                                                                      |
| C11 | Composer window behaviour summarised as "expired state" only                                                 | `isWithinMessagingWindow` is hard-true for WhatsApp and API inboxes. WhatsApp expiry is expressed by locking the editor. Other channels fall back to note mode when `can_reply` is false. See §3.7.                                                                                                                                                                                                                                            | `ReplyBox.vue:243-249,536-541,566-574`                                                                                                   |
| C12 | Route-guard claims (note 11 §0, §8b)                                                                         | Verified structurally. `sla_policies`, `custom_roles` and `agent_capacity_policies` ([ENT — do not copy] features) sit directly in the unguarded `accounts` scope. Campaigns and monitors are guarded. `enterprise?` is true when `enterprise/` exists unless `DISABLE_ENTERPRISE` is set.                                                                                                                                                     | `config/routes.rb:59,185-187,211`; `lib/chatwoot_app.rb:14-17`                                                                           |
| C13 | External-error key                                                                                           | The store reads the snake-case `content_attributes.external_error`; the component reads camel-case `externalError`. Consistent as far as checked, because message objects are camel-cased before rendering (`useCamelCase` in `MessageList.vue`) [I].                                                                                                                                                                                          | `actions.js:69`; `Message.vue:468,653`; `MessageList.vue`                                                                                |

---

## 3. Part A — Dashboard conversation experience

Line counts in §3.11 were re-counted in this pass. Other counts are from note 09.

### 3.1 Component tree

```
routes/dashboard/conversation/ConversationView.vue  (221)
├─ components/ChatList.vue  (1040)                       list column
│  ├─ components/ChatListHeader.vue  (184)               title, status pill, folder scope, filter toggle
│  ├─ components/widgets/ChatTypeTabs.vue  (64)          assignee tabs (Alt+N cycles)
│  ├─ components/ConversationList.vue  (95)              virtua list; load-more sentinel, 100 px margin
│  │  └─ components/ConversationItem.vue  (244)          routing, context menu, bulk selection
│  │     ├─ components/widgets/conversation/ConversationCard.vue  (244)  compact card
│  │     └─ components-next/Conversation/ConversationCard/ConversationCardExpanded.vue  (large screens)
├─ components/widgets/conversation/ConversationBox.vue  (147)
│  ├─ ConversationHeader.vue  (195)                      contact, #id copy, snooze text, HMAC warning, SLA, call, MoreActions
│  │  ├─ MoreActions.vue                                 mute, transcript, auto-translate
│  │  └─ components/buttons/ResolveAction.vue  (264)     resolve / reopen / open; snooze via command bar
│  ├─ MessagesView.vue  (702)                            scroll, older-page load, unread label, folded reply bar
│  │  └─ components-next/message/MessageList.vue  (211)  grouping, reply-to fetch
│  │     └─ components-next/message/Message.vue  (693)   variant, orientation, bubble dispatch
│  │        ├─ MessageMeta.vue (156), MessageStatus.vue (93), MessageError.vue (59)
│  │        └─ bubbles/ (§3.6)
│  └─ components/widgets/conversation/ReplyBox.vue  (1664)  composer and send logic
│     ├─ components/widgets/WootWriter/Editor.vue  (1269)           rich editor, triggers, typing
│     ├─ components/widgets/WootWriter/ReplyBottomPanel.vue  (418)  attach, emoji, audio, templates, send
│     ├─ components/widgets/WootWriter/AudioRecorder.vue  (160)
│     ├─ components/widgets/conversation/ReplyBoxBanner.vue  (113)  self-assign, bot-handoff banners
│     ├─ components/widgets/conversation/CannedResponse.vue  (143)  "/" menu
│     └─ WhatsApp: components/widgets/conversation/WhatsappTemplates/{Modal,TemplatesPicker,WhatsAppTemplateReply}.vue
│               variable form: components-next/whatsapp/WhatsAppTemplateParser.vue  (355)
└─ components/widgets/conversation/ConversationSidebar.vue  (70)  right panel; overlay below 768 px
   └─ routes/dashboard/conversation/ContactPanel.vue  (359)     accordion sections, drag reorder
      └─ ContactInfo, ContactNotes, ConversationInfo, CustomAttributes, SharedFiles, Macros/List  [I, not read]
components-next/Conversation/SidepanelSwitch.vue  (105)  contact-panel toggle
```

Store modules are in §3.4; realtime is in §3.5.

### 3.2 Layout and collapse

- **Desktop columns:** list, thread, and contact sidebar. The sidebar is static from `md` (320 px; 360 px at `2xl`) and becomes a `fixed` overlay below `SMALL_SCREEN_BREAKPOINT` (768 px) [V `components/widgets/conversation/ConversationSidebar.vue:29,54`]. Click-outside closes the overlay [I].
- **Breakpoints:** 768 px and 1,024 px [V `dashboard/constants/globals.js:50-51`]. `ConversationList.vue:33` maps `LARGE_SCREEN_BREAKPOINT` for the expanded card [V; rendering rule I].
- **Expanded layout:** `showConversationList` and `showMessageView` switch between list and thread [I]. `isOnExpandedLayout` is a user display setting, not a breakpoint [I].
- **Collapse control:** `SidepanelSwitch.vue` toggles the contact panel [I]. There is no divider handle with a single chevron and no collapsed icon rail. AGENTS.md §7 specifies the divider-handle design, which Chatwoot does not implement. Treat it as SellerDesk design work, not a port.

### 3.3 Chat list, tabs, filters, search

- **Page size** is 25, hardcoded (`ChatList.vue:240`) [V]. The next page loads when the sentinel enters the 100 px margin (`ConversationList.vue:44`) [V].
- **Status filter** defaults to `open` (`ConversationBasicFilter.vue:41`) [V] with five options: open, resolved, pending, snoozed, all (`:52-68`) [V]. The choice is persisted as `conversations_filter_by` in UI settings [I].
- **Sort** has 12 options (`CHAT_LIST.SORT_ORDER_ITEMS.*`) limited by the account's sort options [V count; the filter source is I].
- **Assignee tabs** in `ChatTypeTabs.vue`: Mine, Unassigned, All and others [I]. `Alt+N` cycles them [V `:33`].
- **Tab matching** runs client-side over the loaded list through `applyPageFilters` (`store/modules/conversations/helpers.js:68`) [V]. See §3.9 and §3.14 item 1.
- **Folders** (saved custom views) are created, edited and deleted from `ChatListHeader.vue`. Leaving a folder resets the list [I].
- **Bulk selection** covers only the loaded list [I]. Resolving a conversation with required attributes opens a modal (`ChatList.vue`, `handleResolveConversation`) [I].
- **Empty and loading states** use i18n keys `LOADING`, `NO_MESSAGES`, `NO_CONTENT`, `EOF` [I]. No-results copy was not checked.
- **Search** box: `CHAT_LIST.SEARCH` key [I]. Server-side search is in Part B §4.8.

### 3.4 Vuex state design

**Conversations module state** [V `store/modules/conversations/index.js:11-28`]: `allConversations`, `attachments`, `listLoadingStatus`, `chatStatusFilter` (default `STATUS_TYPE.OPEN`), `chatSortFilter` (default `LATEST`), `currentInbox`, `selectedChatId`, `appliedFilters`, `appliedFiltersSortBy`, `contextMenuChatId`, `conversationParticipants`, `conversationLastSeen`, `syncConversationsMessages`, `conversationFilters`, `copilotAssistant`, `autoTranslating`. Messages live inside each conversation object (`chat.messages`) [V `getters.js:190`].

**Modules** (sizes from note 09 unless re-counted):

| Module                   | File                                                                                                              | Role                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| conversations            | `store/modules/conversations/index.js` (454)                                                                      | list, selection, applied filters, sync cursors           |
| conversations actions    | `store/modules/conversations/actions.js` (740)                                                                    | fetch, send, sync, status, assign                        |
| getters                  | `store/modules/conversations/getters.js` (290)                                                                    | tab lists, filtered list, unread count                   |
| helpers                  | `store/modules/conversations/helpers.js` (223); `helpers/filterHelpers.js` (529); `helpers/actionHelpers.js` (79) | tab predicates, sort, filter matcher, list building      |
| conversationPage         | `store/modules/conversationPage.js` (84)                                                                          | page offset per tab; `hasEndReached`; reset              |
| conversationStats        | `store/modules/conversationStats.js` (132)                                                                        | `/meta` counts; debounce tiers; request guard            |
| conversationUnreadCounts | `store/modules/conversationUnreadCounts.js` (103)                                                                 | sidebar badge counts; errors ignored                     |
| draftMessages            | `store/modules/draftMessages.js` (55)                                                                             | drafts persisted to LocalStorage on every set and remove |
| conversationTypingStatus | `store/modules/conversationTypingStatus.js` (72)                                                                  | typing on and off through the API                        |
| customViews              | `store/modules/customViews.js` (205)                                                                              | folders; active folder; unread refresh                   |
| bulkActions              | `store/modules/bulkActions.js` (74)                                                                               | selected ids (Set-deduped); `process()`                  |

**Rules that matter for a port**

- **Merge.** `SET_ALL_CONVERSATION` merges the incoming list and keeps the selected chat's messages [I]. `UPDATE_CONVERSATION` ignores an update with an older `updated_at` [I].
- **Filter apply.** `applyConversationFilters` stores filters and sort, empties the list, and resets the page to 1 [V `actions.js:670-678`].
- **Page size.** Messages load 20 at a time (`MESSAGES_PER_PAGE`, `actions.js:32`) [V]. Older messages load when `scrollTop < 100` [I].
- **Pending message.** `createPendingMessage` (`helper/commons.js:46-60`) [V] sets a temp uuid as both `id` and `echo_id`, status `PROGRESS`, type `OUTGOING`, and `created_at` in unix seconds. `echo_id` is not persisted by Chatwoot (D14; [I; note 12 claim 6]), so the match is valid only for the session that created it.
- **Pending replaced.** The server response replaces the pending message with status `SENT` (`actions.js:406-427`) [V]. On error, the message becomes `FAILED` with `meta.error`, and the error is rethrown (`actions.js:428-436`) [V].
- **Drafts.** Written to `LocalStorage` on every set and remove (`draftMessages.js:37,42`) [V]; removed after a successful send (`ReplyBox.vue:1016`) [V]. AGENTS.md §5 keeps drafts local, which matches.
- **Unread count.** `getUnreadCount` returns `[]` when no chat is selected and a number otherwise (`getters.js:187-196`) [V]. The number counts only loaded messages that are newer than `agent_last_seen_at`, incoming (type 0) and not private [V]. It undercounts long threads [I]. Chatwoot's cursor is not a SellerDesk input (D8).
- **Stats.** `/meta` counts use debounce tiers chosen by count (1 s and 5 s for small lists, 7.5 s and 20 s above 100, 15 s and 30 s above 2,000 or at zero) and a request-id stale-response guard [I]. The meaning of each pair is unresolved (note 09 §12 item 7).

### 3.5 Realtime and reconnect recovery

**Transport.** `shared/helpers/BaseActionCableConnector.js` sends a presence update every 20,000 ms (`:3`) and checks reconnect every 1,000 ms (`:4,74`) [V]. The subscription is `RoomChannel` with `pubsub_token`, `account_id` and `user_id` [I]. Chatwoot's ActionCable is not a SellerDesk dependency (D7). `@rails/actioncable` 6.1.3 is pinned (`package.json:55`) [V]; its native compatibility is unchecked [S].

**Event map.** `helper/actionCable.js:42-76` maps 33 event names to handlers [V]:

| Group                                   | Events                                                                                                                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Messages                                | `message.created`, `message.updated`                                                                                                                                                                                                              |
| Conversations                           | `conversation.created`, `conversation.updated`, `conversation.status_changed`, `conversation.read`, `conversation.unread_count_changed`, `conversation.bot_handoff`, `conversation.contact_changed`, `conversation.mentioned`, `assignee.changed` |
| Typing                                  | `conversation.typing_on`, `conversation.typing_off`                                                                                                                                                                                               |
| Contacts                                | `contact.updated`, `contact.deleted`                                                                                                                                                                                                              |
| Notifications                           | `notification.created`, `notification.updated`, `notification.deleted`                                                                                                                                                                            |
| Presence and session                    | `presence.update`, `user:logout`, `page:reload`, `monitor.updated`                                                                                                                                                                                |
| Account                                 | `account.cache_invalidated`, `account.enrichment_completed`, `account.billing_updated`                                                                                                                                                            |
| Copilot and Captain [ENT — do not copy] | `copilot.message.created`, `copilot.message.updated`, `captain.playground.response`                                                                                                                                                               |
| Voice calls                             | `voice_call.incoming`, `voice_call.accepted`, `voice_call.outbound_connected`, `voice_call.outbound_accepted`, `voice_call.ended` ([ENT — do not copy] feature events [I])                                                                        |

**Key handler behaviour** [I unless tagged]:

- `message.created`: appends to the conversation, plays an audio alert, and updates last activity.
- `conversation.created`: inserts only if the conversation passes the current filters, folder and inbox guard (`addConversation`).
- Status, updated, read and assignee handlers update the in-memory conversation; updates with an older `updated_at` are ignored [I].
- `conversation.unread_count_changed` and mention-driven refetches are throttled at 5,000 ms [V `actionCable.js:20`]. A filtered unread refresh that fails retries after 30,000 ms plus up to 15,000 ms of jitter [V `actionCable.js:22-28`; duplicated at `customViews.js:10-14`].
- `conversation.bot_handoff` shows a banner and alerts after a 2,500 ms window [V `actionCable.js:21,153`; banner I].
- Remote typing clears after 30 s [V `actionCable.js:376`].

**Reconnect** (`helper/ReconnectService.js`):

- `MAX_DISCONNECT_SECONDS = 10800` (`:9`) [V]. When the browser's `online` event fires after at least 3 hours offline, the page reloads (`:39-44`) [V].
- Conversation route: refetch page 1 with `replaceExisting: true` for the current filters (`:46-70`) [V]. The replacement discards pages beyond 1 [I]. How later pages return is not traced [I].
- Active conversation: `getConversation` and `syncActiveConversationMessages` [I].
- **Missed-event sync** is one `after`-cursor request (`actions.js:248-253`) with no loop [V]. The backend returns at most 100 messages for `after` (`message_finder.rb:39-40`) [V]. More than 100 missed messages are therefore not recovered by this path [I].
- There are no sequence numbers and no replay. A lost event is recovered only by a refetch [I]. This is the failure shape D6 and D7 are designed against.

### 3.6 Message rendering

**Bubble dispatch.** `components-next/message/Message.vue` (693 lines) dispatches on variant (activity or bubble), orientation and content type [I]. Bubble files [V]: `Activity`, `Audio`, `Base`, `BaseAttachment`, `CSAT`, `Contact`, `Dyte`, `Email/`, `Embed`, `Fallback`, `File`, `Form`, `Image`, `InstagramStory`, `Location`, `Text/`, `Unsupported`, `Video`, `VoiceCall`, `WhatsappFlowResponse`. Read in depth by note 09: `Base`, `Text/Index`, `Text/FormattedContent`, `Image`, `Unsupported`, `Fallback`, `Location`, `InstagramStory`, `BaseAttachment`, `Form`, `CSAT`, `Activity`. Not read: `Email/`, `VoiceCall`, `Audio`, `Video`, `File`, `Embed`, `Contact`, `Dyte`, `WhatsappFlowResponse`.

**Markdown.** `shared/helpers/MessageFormatter.js:69-78` configures markdown-it with `html: false`, `xhtmlOut: true`, `breaks: true`, `linkify`, `typographer: true` and `maxNesting: 20` [V]. Plugins: mention links (`mention://user|team/<id>/<name>`), image sizing from `cw_image_width` and `cw_image_height`, hard-break linkify, and link attributes (`rel="noreferrer noopener nofollow"`, `target="_blank"`) [I]. Tweet mode rewrites `@user` and `#tag` [I].

**Sanitising.** `vue-dompurify-html` (`package.json:106`) with DOMPurify 3.4.16 (`:77`). `tool://` links are allowed and `target="_blank"` is forced [I]. `plainText` uses `DOMParser` [I]. Native must not render HTML strings (§3.12).

**Status ticks.** Gate [V `MessageMeta.vue:44-55`]: shown only for OUTGOING (type 1) and TEMPLATE (type 3) messages. Hidden for private messages, FAILED status and deleted messages. `statusToShow` returns READ, then DELIVERED, then SENT, and falls back to PROGRESS, which renders as a spinner [V `:130-136`].

Per-channel rules [V `MessageMeta.vue:56-128`]:

| Channel (predicate)         | Sent                        | Delivered                 | Read                              |
| --------------------------- | --------------------------- | ------------------------- | --------------------------------- |
| Email                       | `source_id` present         | never                     | never                             |
| WhatsApp                    | `source_id` and status SENT | `source_id` and DELIVERED | `source_id` and READ              |
| Twilio                      | `source_id` and SENT        | `source_id` and DELIVERED | `source_id` and READ              |
| SMS                         | `source_id` and SENT        | `source_id` and DELIVERED | never                             |
| Facebook, Instagram, TikTok | `source_id` and SENT        | `source_id` and DELIVERED | `source_id` and READ              |
| Telegram                    | `source_id` and SENT        | never                     | never                             |
| LINE                        | always                      | status DELIVERED          | never                             |
| API inbox                   | status SENT                 | status DELIVERED          | status READ (no `source_id` gate) |
| Web widget                  | never                       | status SENT               | status READ                       |
| Any other channel           | never                       | never                     | never (spinner)                   |

Consequences [V]: a WhatsApp message in status SENT with no `source_id` spins indefinitely. A web-widget message in SENT shows the delivered icon. Chatwoot writes `source_id` after a successful WhatsApp send (`app/services/whatsapp/send_on_whatsapp_service.rb:50,55`), so the WhatsApp sent tick reflects provider acceptance. Writing `source_id` on the request suppresses the provider send (Part B §4.1 and [I; note 12 claim 7]), so the gate cannot be reproduced by writing the field (D14).

Icons and timing [I]: sent is a check; delivered and read are a double check; progress is a 12-frame clock. The clock uses a 500 ms interval, and whether it starts at mount is unverified (note 09 §3.5, INFERRED). Read colour `#7EB6FF`.

**Failed messages and retry.**

- `MessageError.vue:20-23`: `canRetry = !hasOneDayPassed(createdAt) && (hasContent || hasAttachments)`. The button renders only when `canRetry` (`:50`) [V]. The one-day window is the only time limit [V].
- Store: a retry goes to `MessageApi.retry` only when status is FAILED and `content_attributes.external_error` is non-empty (`actions.js:61-70`, `:413-415`) [V]. Otherwise the message is posted again with `MessageApi.create` [V].
- The error bubble renders only when `contentAttributes.externalError` is set (`Message.vue:653-656`) [V]. A UI-side failure (no external error) therefore shows no error bubble and no Retry button, and its ticks are hidden because status is FAILED (`MessageMeta.vue:47`) [I]. Chatwoot gives the user no explanation in that case [I].

**Grouping.** `shouldGroupWithNext` (`components-next/message/MessageList.vue:125-144`) groups a message with the next when both share sender and type, the next is not failed, they are not both templates, and `Math.floor(createdAt/60)` matches [V]. A pair at 10:00:59 and 10:01:01 is not grouped [I].

**Avatar and sides.** Avatar only when `!shouldGroupWithNext && shouldShowAvatar` (`Message.vue`, near line 629) [I]. Incoming contact messages have no avatar. Messages with no sender render on the agent side [I].

**Date separators.** None [V; C10].

**Reply-to.** The reply reference comes from the `in_reply_to` content attribute [I]. `fetchReplyMessage` (`MessageList.vue:88-112`) fetches the window and caches a null result [V]; see C1. Clicking the preview scrolls to the original, which is highlighted for 1,000 ms (`Message.vue:570-575`) [V].

**Scroll.** Opening a conversation scrolls to the first unread message, otherwise to the bottom (`MessagesView.vue:454-455`) [V]. A resize guard keeps the view at the end when the list shrinks (`MessagesView.vue:149-160`) [V]. The older-page threshold `scrollTop < 100` [I]. The unread label shows `9+` above 9 (`MessagesView.vue:339-346`) [V]. No "new messages" pill exists [I].

### 3.7 Composer

**Window and reply mode** [V `ReplyBox.vue:243-256,536-541,566-574`]:

- `isWithinMessagingWindow = can_reply || isAWhatsAppChannel || isAPIInbox`. For WhatsApp and API inboxes it is true regardless of `can_reply`.
- `isEditorDisabled` is true for WhatsApp and API inboxes when not in note mode and `!can_reply`. This is how the WhatsApp expired state is shown: the editor locks, and the template path is offered [I for the template path].
- `canSendPublicReply` requires the window, no AI-owned pending conversation, and no Instagram reply restriction [V].
- On conversation change, reply mode is REPLY inside the window and NOTE outside it [V].
- For Instagram, the restriction is advisory. `can_reply` drives the UI, and Chatwoot does not block the send (D11; [I; note 12 claim 8]).

**Reply vs private note.** Modes are `REPLY_EDITOR_MODES.REPLY` and `.NOTE` [V]. Private notes send with `private: true`, use the broader file-type list, show a lock icon and no status tick (`MessageMeta.vue:152`) [V], and use a different send colour [I]. Private notes never reach the channel (§4.2).

**Canned "/" menu.** `CannedResponse.vue` (143 lines) is shown when `shouldShowCannedResponses` is true (`WootWriter/Editor.vue:263`) [V]. Search uses `@chatwoot/pico-search` [I]. Variables resolve client-side (`helper/editorHelper.js`) [I]. The server renders Liquid on every outgoing message, including API sends (§4.1; `app/models/concerns/liquidable.rb:6,38,42`) [V].

**Emoji.** `ReplyBottomPanel.vue` exposes `toggleEmojiPicker` [V `:61`]. The picker implementation was not read [I].

**Attachments.** Limit: the installation setting, capped by the channel limit (`fileUploadMixin.js`, `maxSizeFor`) [V]. Allowed types by channel: `isFileTypeAllowedForChannel` in `shared/helpers/FileHelper.js` [I]; paste checks it [I]. Uploads use multipart or direct upload [I].

**Audio recorder.** Gated by `FEATURE_FLAGS.VOICE_RECORDER` (`ReplyBottomPanel.vue:194`) [V]. MP3 encoding uses `@breezystack/lamejs` (`audioConversionUtils.js:1,79`) [V]. WebM-to-OGG remux, a WAV writer and a WaveSurfer record plugin are present [I]. Not in the first native version (§3.11 row 28).

**WhatsApp templates.** Picker: `WhatsappTemplates/TemplatesPicker.vue` (228 lines) [I]. Variable form: `components-next/whatsapp/WhatsAppTemplateParser.vue` (355 lines) [V]. Template sends carry `template_params` and skip Chatwoot's 24-hour check [I; note 11 §1c]. The approved-only rule is D17.

**Send path and error visibility** [V]:

- `ReplyBox.sendMessage` awaits `createPendingMessageAndSend` (`ReplyBox.vue:1010-1016`).
- `createPendingMessageAndSend` calls `dispatch('sendMessageWithData', ...)` without `await` or `return` (`actions.js:401-404`).
- `sendMessageWithData` marks the message FAILED and rethrows (`actions.js:406-436`). The caller does not await the dispatch, so `ReplyBox` never sees the error. Failures appear only as FAILED pending messages in the thread. The rethrow surfaces as an unhandled promise rejection [I].
- `MESSAGE_SENT` is emitted and `removeFromDraft()` runs once the pending message exists, before the server responds (`ReplyBox.vue:1011-1016`) [V].

**Confirmations** [V]:

- Undefined template or canned variables: confirm before sending (`ReplyBox.vue:980-1001`, using `getUndefinedVariablesInMessage` from `@chatwoot/utils`).
- WhatsApp, Instagram and TikTok multi-message sends: confirm (`ReplyBox.vue:884-899`). Instagram and TikTok always send text and attachments as separate messages, per the comment at `:893-897`.

**Typing.** `createTypingIndicator` from `@chatwoot/utils` (`Editor.vue:74,189`) [V]. Idle time 4,000 ms (`Editor.vue:127`) [V]. Typing is not exposed in SellerDesk (D23).

**Enter to send.** Driven by `useUISettings` (`editor_message_key`, `enter_to_send_enabled`) [I].

### 3.8 Actions and contact sidebar

- **Resolve, reopen and open:** `buttons/ResolveAction.vue` (264 lines) [I]. Shortcuts `Alt+KeyM`, `Alt+KeyE` (with a Chrome conflict note at `:146-150`) and `$mod+Alt+KeyE` [V `:142-156`].
- **Store actions that swallow errors** (empty catch) [V]: `assignAgent` (`actions.js:319`), `assignTeam` (`:346`), `toggleStatus` (`:362`), `muteConversation` and `unmuteConversation` (`:624-640`), `assignPriority` (`:703-716`). `sendEmailTranscript` (`:642`) is the exception and propagates errors [I].
- **Success alerts:** `MoreActions.vue` shows success unconditionally [I]. Do not extend this to resolve and assign flows.
- **Mute** is not a plain mute. On the server it resolves the conversation, sets `contact.blocked = true` and adds a "muted" activity message (`app/models/concerns/conversation_mute_helpers.rb:5-10`) [V]. D21 says Mute is not used.
- **Contact panel:** accordion sections, persisted order and open flags, and drag-to-reorder through `vuedraggable` (`package.json:112`) [V dependency; panel behaviour I].
- **Contact history** (`composables/useContactConversationNavigation.js`, 154 lines) [I]: applies a `contact_id` equal-to filter sorted `CREATED_AT_DESC`, walks older and newer conversations, and in reading-history mode hides the reply box until the agent reveals it. This is a candidate interaction only. AGENTS.md does not name it.

### 3.9 Filters and client-side matching

- **Tab predicates:** `filterByStatus` (`helpers.js:40`), `filterByUnattended` (`:57`), `applyPageFilters` (`:68`), `applyRoleFilter` (`:104`), `sortComparator` (`:219`) [V].
- **Advanced matcher:** `helpers/filterHelpers.js` (529 lines, V), exported `createFiltersMatcher` (`:526`) [V]. Spec: `helpers/specs/filterHelpers.spec.js` (1,991 lines) [V]. Semantics [I]: equal-to with array values is an OR; contains is case-insensitive and string-only; date-only values compare by UTC day; timestamp filters use local midnight through date-fns-tz; json-logic evaluates AND before OR; AI assignees are excluded from `matchesConversationCondition`.
- **Server payload:** `helper/filterQueryGenerator.js` (45 lines) [V]. Requests go to `GET /conversations` and `POST /conversations/filter` [I].
- **Validation:** `helper/validations.js` (231 lines): `validateSingleFilter` and `parseRouteFilters` for `?filters=` JSON [I].
- **Known data issue:** `referer` appears three times in `components/widgets/conversation/advancedFilterItems/index.js` (lines 90, 114 and 179) with inconsistent operators [I].
- **Realtime matching:** `addConversation` consults filters, folders and the inbox guard [I]. The update path was not confirmed [I].
- **Port candidates:** `filterHelpers.js` and `helpers.js` are the strongest candidates. Their package dependencies are json-logic-js, date-fns-tz and date-fns (`package.json:75-76,85`) [V]. Module-level imports were not re-read [I].

### 3.10 Keyboard, accessibility and responsive behaviour

| Shortcut                            | Action                             | Source                                                             |
| ----------------------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| Alt+J, Alt+K                        | previous and next conversation     | `composables/chatlist/useChatListKeyboardEvents.js:49,53` [V]      |
| Alt+N                               | cycle assignee tabs                | `components/widgets/ChatTypeTabs.vue:33` [V]                       |
| Cmd+/, Cmd+Esc                      | open shortcut modal                | `components-next/sidebar/useSidebarKeyboardShortcuts.js:18,21` [V] |
| Alt+C, Alt+V, Alt+R, Alt+S          | sidebar sections                   | same file, `:24,27,30,33` [V keys; section mapping I]              |
| Alt+P, Alt+L                        | reveal the folded reply bar        | `MessagesView.vue:146-147` [V]                                     |
| Alt+M, Alt+E, Cmd+Alt+E             | resolve and reopen actions         | `components/buttons/ResolveAction.vue:142,146,156` [V]             |
| Enter, Cmd/Ctrl+Enter, Cmd+K, Cmd+Z | composer send, newline, link, undo | `ReplyBox.vue` [I]                                                 |
| Cmd+Alt+A                           | attach                             | `ReplyBottomPanel.vue` [I]                                         |

Bindings use `tinykeys` through `composables/useKeyboardEvents.js` (90 lines), with a QWERTZ remap [I].

**Accessibility.** ARIA roles, focus management and screen-reader labels were not audited [I]. Observed gaps: no document-title unread indicator (only a favicon change) [I]; no new-messages pill [I]; `ON_MESSAGE_LIST_SCROLL` and `clearSearchInput` are emitted with no consumer [I]. Keyboard, focus and screen-reader behaviour must be designed for SellerDesk (AGENTS.md §9). None of it ports as is.

**Responsive.** Breakpoints in §3.2. The list and thread switch in expanded layout. The sidebar is an overlay below 768 px [V].

### 3.11 Portability table

**Decision key.** **PORT** copies logic (MIT code; root notice kept). **REIMPLEMENT** rebuilds the behaviour in SellerDesk. **SKIP** is web-only or out of scope. Line counts marked [V] were re-counted; others come from note 09.

| #   | Area                          | Chatwoot file (lines)                                                                                                                                                      | Matching spec (lines)                                                                                              | Deps                                                                    | Decision                                            | Notes                                                                                  |
| --- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1   | Advanced filter matcher       | `dashboard/store/modules/conversations/helpers/filterHelpers.js` (529 [V])                                                                                                 | `…/helpers/specs/filterHelpers.spec.js` (1,991 [V])                                                                | json-logic-js, date-fns-tz, date-fns                                    | PORT                                                | Largest reusable piece. Check date-fns version (2.21.1) on native.                     |
| 2   | Tab, sort and page helpers    | `…/conversations/helpers.js` (223 [V])                                                                                                                                     | `…/conversations/specs/helpers.spec.js` (276 [V]); `…/store/modules/specs/conversations/helpers.spec.js` (194 [V]) | none                                                                    | PORT                                                | Two specs cover this module.                                                           |
| 3   | Route list builders           | `…/conversations/helpers/actionHelpers.js` (79)                                                                                                                            | `…/helpers/specs/actionHelpers.spec.js` (46 [V])                                                                   | routing                                                                 | PORT list building; REIMPLEMENT route predicates    |                                                                                        |
| 4   | Conversation helper           | `dashboard/helper/conversationHelper.js` (94)                                                                                                                              | `dashboard/helper/specs/conversationHelper.spec.js` (101 [V])                                                      | none                                                                    | PORT                                                | Last message, WhatsApp source-id dedupe, unread from Chatwoot cursor (not used by D8). |
| 5   | Server filter payload         | `dashboard/helper/filterQueryGenerator.js` (45 [V])                                                                                                                        | `…/specs/filterQueryGenerator.spec.js` (157)                                                                       | none                                                                    | PORT                                                |                                                                                        |
| 6   | Filter validation             | `dashboard/helper/validations.js` (231 [V])                                                                                                                                | `…/specs/validations.spec.js` (190)                                                                                | none                                                                    | PORT `validateSingleFilter`, `parseRouteFilters`    | Automation validators not read.                                                        |
| 7   | Time helpers                  | `shared/helpers/timeHelper.js` (159 [V])                                                                                                                                   | `…/specs/timeHelper.spec.js` (268)                                                                                 | date-fns                                                                | PORT                                                | Includes the one-day check. Check locale and timezone on native.                       |
| 8   | File limits and types         | `shared/helpers/FileHelper.js` (87 [V])                                                                                                                                    | `…/specs/FileHelper.spec.js` (248)                                                                                 | `@chatwoot/utils` (NOT VERIFIED); `dashboard/helper/inbox.js` (252 [V]) | PORT with reimplemented subset                      | Limits are installation-driven (C3).                                                   |
| 9   | Channel max length            | `shared/helpers/MessageTypeHelper.js` (25 [V])                                                                                                                             | `…/specs/MessageTypeHelper.spec.js` (24)                                                                           | none                                                                    | PORT                                                | Values in §3.13.                                                                       |
| 10  | Shared constants              | `shared/constants/messages.js` (170)                                                                                                                                       | none                                                                                                               | none                                                                    | PORT                                                | CSAT entries carry i18n keys.                                                          |
| 11  | Dashboard constants           | `dashboard/constants/globals.js` (84)                                                                                                                                      | none                                                                                                               | none                                                                    | PORT selectively                                    | Breakpoints are web layout values.                                                     |
| 12  | Component constants           | `dashboard/components-next/message/constants.js` (114 [V])                                                                                                                 | none                                                                                                               | none                                                                    | PORT                                                | Enums for variant, orientation, status, types.                                         |
| 13  | Pending message builder       | `dashboard/helper/commons.js` (122 [V])                                                                                                                                    | `…/specs/commons.spec.js` (205)                                                                                    | uuid                                                                    | PORT `createPendingMessage`                         |                                                                                        |
| 14  | Stats debounce and race guard | `dashboard/store/modules/conversationStats.js` (132)                                                                                                                       | `…/specs/conversationStats/races.spec.js` (315 [V])                                                                | Vuex                                                                    | PORT as plain functions                             | Pair meaning unresolved.                                                               |
| 15  | Latest-request guard          | `dashboard/composables/useAbortableRequest.js` (62)                                                                                                                        | `…/composables/spec/useAbortableRequest.spec.js` (120)                                                             | Vue ref                                                                 | REIMPLEMENT                                         | Keep "abort the previous run" behaviour.                                               |
| 16  | Markdown renderer             | `shared/helpers/MessageFormatter.js` (156 [V])                                                                                                                             | `…/specs/MessageFormatter.spec.js` (341); `shared/composables/specs/useMessageFormatter.spec.js`                   | markdown-it `^14.3.2`, markdown-it-link-attributes `^4.0.1`             | PORT options and plugins                            | DOM-dependent parts per §3.12. Verify the package licence before copying it.           |
| 17  | Markdown plugins              | `shared/helpers/markdownIt/link.js` (70), `linkifyHardBreak.js` (12)                                                                                                       | covered by #16                                                                                                     | markdown-it                                                             | PORT with #16                                       |                                                                                        |
| 18  | HTML sanitiser                | `shared/helpers/HTMLSanitizer.js` (34)                                                                                                                                     | `shared/helpers/specs/HTMLSanitizer.spec.js` (32 [V])                                                              | dompurify 3.4.16                                                        | SKIP on native                                      | Web only. Do not render HTML strings on native.                                        |
| 19  | Event-to-store mapping        | `dashboard/helper/actionCable.js` (551 [V])                                                                                                                                | `dashboard/helper/specs/actionCable.spec.js` (457)                                                                 | @rails/actioncable 6.1.3                                                | REIMPLEMENT                                         | Throttles and alert windows from §3.5. Not consumed by SellerDesk (D7).                |
| 20  | Connector                     | `shared/helpers/BaseActionCableConnector.js` (96)                                                                                                                          | covered by #19                                                                                                     | @rails/actioncable                                                      | REIMPLEMENT timers                                  | Do not mark PORT; the package source is absent.                                        |
| 21  | Reconnect recovery            | `dashboard/helper/ReconnectService.js` (146 [V])                                                                                                                           | `…/specs/ReconnectService.spec.js` (333)                                                                           | `window` online and reload                                              | REIMPLEMENT                                         | Web-specific reload rule.                                                              |
| 22  | Handoff alert timing          | in `actionCable.js`                                                                                                                                                        | `dashboard/helper/specs/handoffAlertWindow.spec.js` (399 [V])                                                      | none                                                                    | REIMPLEMENT timing rules                            |                                                                                        |
| 23  | Mark-read timing              | `dashboard/store/modules/conversations/actions/messageReadActions.js` (35)                                                                                                 | none                                                                                                               | none                                                                    | REIMPLEMENT                                         | Server write is immediate; local commit delayed (C2).                                  |
| 24  | Drafts                        | `dashboard/store/modules/draftMessages.js` (55)                                                                                                                            | none                                                                                                               | LocalStorage                                                            | REIMPLEMENT                                         | AsyncStorage or in-memory on native.                                                   |
| 25  | Message list scroll           | `dashboard/components/widgets/conversation/MessagesView.vue` (702 [V])                                                                                                     | none                                                                                                               | DOM scroll APIs                                                         | REIMPLEMENT logic                                   | First-unread scroll, older-page load, position keep.                                   |
| 26  | Audio alerts                  | `dashboard/helper/AudioAlerts/DashboardAudioNotificationHelper.js` (224 [V]); `AudioNotificationStore.js` (47)                                                             | none                                                                                                               | Web Audio                                                               | REIMPLEMENT                                         |                                                                                        |
| 27  | Visibility and favicon        | `dashboard/helper/AudioAlerts/WindowVisibilityHelper.js` (21 [V]); `faviconHelper.js` (21 [V])                                                                             | `…/AudioAlerts/specs/WindowVisibilityHelper.spec.js` (114 [V])                                                     | DOM                                                                     | REIMPLEMENT visibility with AppState; SKIP favicon  |                                                                                        |
| 28  | Audio recording               | `dashboard/components/widgets/WootWriter/AudioRecorder.vue` (160 [V]); `WootWriter/utils/audioConversionUtils.js` (162 [V]); `WootWriter/utils/webmOpusToOgg.js` (464 [V]) | none                                                                                                               | `@breezystack/lamejs`, wavesurfer.js 7.8.6, MediaRecorder               | SKIP first version                                  | Decide the format on native (note 09 §8.2).                                            |
| 29  | Keyboard                      | `dashboard/composables/useKeyboardEvents.js` (90)                                                                                                                          | none                                                                                                               | tinykeys `^3.0.0`                                                       | SKIP native; REIMPLEMENT only for web hardware keys |                                                                                        |
| 30  | Contact history navigation    | `dashboard/composables/useContactConversationNavigation.js` (154)                                                                                                          | none                                                                                                               | none                                                                    | REIMPLEMENT behaviour                               | Candidate only.                                                                        |
| 31  | Bulk selection                | `dashboard/composables/chatlist/useBulkActions.js` (273 [V]); `store/modules/bulkActions.js` (74)                                                                          | none                                                                                                               | none                                                                    | REIMPLEMENT                                         | Select-all covers only the loaded list.                                                |
| 32  | Folders                       | `dashboard/store/modules/customViews.js` (205 [V])                                                                                                                         | none                                                                                                               | none                                                                    | REIMPLEMENT                                         |                                                                                        |
| 33  | Sidebar unread counts         | `dashboard/store/modules/conversationUnreadCounts.js` (103)                                                                                                                | none                                                                                                               | none                                                                    | REIMPLEMENT                                         | D8 supersedes Chatwoot counts.                                                         |
| 34  | Chatwoot billing client       | `dashboard/api/enterprise/account.js`                                                                                                                                      | none                                                                                                               | `/enterprise/api/v1/*`                                                  | SKIP                                                | MIT code bound to Chatwoot's billing backend (note 09 §0). Do not port.                |
| 35  | Vue components                | all `.vue` files in §3.1                                                                                                                                                   | none                                                                                                               | Tailwind and the Chatwoot design system                                 | REIMPLEMENT                                         | Use as behaviour spec only; do not copy templates or styles.                           |

### 3.12 Web-only pieces needing native replacements

Native choices are for implementation time. Any new package needs justification under AGENTS.md §10.

| Web mechanism (Chatwoot)                               | Where                                   | Native replacement                                        |
| ------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------- |
| `v-dompurify-html` and HTML strings                    | `bubbles/Base.vue`, reply preview       | RN text components built from markdown tokens             |
| `DOMParser` in `plainText`                             | `MessageFormatter.js`                   | Strip text from markdown-it tokens                        |
| DOMPurify                                              | `HTMLSanitizer.js`                      | None; do not render HTML                                  |
| `tinykeys` shortcuts                                   | `useKeyboardEvents.js` and components   | Hardware-keyboard handling, web only                      |
| Favicon and document title                             | `faviconHelper.js`                      | None (see gotcha 12, §3.15)                               |
| `document.visibilityState` and window focus            | `WindowVisibilityHelper.js`             | `AppState`                                                |
| Web Audio notification sounds                          | `DashboardAudioNotificationHelper.js`   | Native audio playback                                     |
| `MediaRecorder`, `@breezystack/lamejs`, WaveSurfer     | recorder utilities                      | Native audio recording; format decided on native          |
| `LocalStorage` and `sessionStorage`                    | drafts, reply-to, collapse state        | AsyncStorage or in-memory                                 |
| `IntersectionObserver` load-more                       | `ConversationList.vue`                  | End-reached list callback                                 |
| `window` `online` event and `location.reload()`        | `ReconnectService.js`                   | Network status, AppState and query refetch (AGENTS.md §5) |
| `window.innerWidth` breakpoints                        | `ConversationSidebar.vue`, `globals.js` | Responsive hooks (Unistyles, D19)                         |
| `vuedraggable`                                         | `ContactPanel.vue`                      | Native reorder pattern if needed                          |
| `virtua` list                                          | `ConversationList.vue`                  | Native virtualised list                                   |
| `@vueuse/core` (`useIntervalFn`, breakpoints, storage) | several composables                     | Native equivalents                                        |

### 3.13 Constants, thresholds and i18n groups

**Enumerations** [V `shared/constants/messages.js` for names; values from note 09]:

- `MESSAGE_STATUS`: failed, sent, delivered, read, progress.
- `MESSAGE_TYPE`: INCOMING 0, OUTGOING 1, ACTIVITY 2, TEMPLATE 3.
- `CONVERSATION_STATUS`: open, resolved, pending, snoozed. The filter adds `all`.
- `CONVERSATION_PRIORITY`: urgent, high, medium, low. Order values 4, 3, 2, 1.
- `CSAT_RATINGS`: five entries valued 1 to 5, with `CSAT.RATINGS.*` translation keys.
- `AUDIO_FORMATS`: webm, ogg, mp3, wav.
- `MESSAGE_VARIABLES`: 13 keys, for example `contact.name`, `agent.first_name`, `inbox.id` (picker: `VariableList.vue`).

**Maximum message length per channel** (`shared/helpers/MessageTypeHelper.js`) [I]: general 10,000; Facebook 2,000; Instagram 1,000; TikTok 6,000; Twilio SMS 320; Twilio WhatsApp 1,600; WhatsApp Cloud 4,096; Bandwidth SMS 160; Telegram 4,096; LINE 2,000; email 25,000. Confirm the Instagram and WhatsApp values against current Meta documentation at kickoff (D24).

**Timing and count thresholds:**

| Name                           | Value                          | Source                                             |
| ------------------------------ | ------------------------------ | -------------------------------------------------- |
| Messages per page              | 20                             | `actions.js:32` [V]                                |
| Conversations per page         | 25                             | `ChatList.vue:240` [V]                             |
| Backend message `after` limit  | 100                            | `app/finders/message_finder.rb:39-40` [V]          |
| Backend message `before` limit | 20                             | `message_finder.rb:43-47` [V]                      |
| Backend message between limit  | 1,000                          | `message_finder.rb:50-53` [V]                      |
| Presence update                | 20,000 ms                      | `BaseActionCableConnector.js:3` [V]                |
| Reconnect check                | 1,000 ms                       | `BaseActionCableConnector.js:4` [V]                |
| Reconnect reload threshold     | 10,800 s                       | `ReconnectService.js:9` [V]                        |
| Unread refetch throttle        | 5,000 ms                       | `actionCable.js:20` [V]                            |
| Filtered unread retry          | 30,000 ms + up to 15,000 ms    | `actionCable.js:22-28`; `customViews.js:10-14` [V] |
| Handoff alert window           | 2,500 ms                       | `actionCable.js:21` [V]                            |
| Remote typing clear            | 30 s                           | `actionCable.js:376` [V]                           |
| Typing idle (send)             | 4,000 ms                       | `Editor.vue:127` [V]                               |
| Mark-read local commit         | 4,000 ms                       | `messageReadActions.js:11-14` [V]                  |
| Message highlight              | 1,000 ms                       | `Message.vue:575` [V]                              |
| Status clock frame             | 500 ms                         | `MessageStatus.vue` [I]                            |
| Older-page threshold           | `scrollTop < 100`              | `MessagesView.vue` [I]                             |
| List load-more margin          | 100 px                         | `ConversationList.vue:44` [V]                      |
| Reply-to window                | id minus 100 to id plus 100    | `MessageList.vue:97-98` [V]                        |
| Retry window                   | one day                        | `MessageError.vue:23` [V]                          |
| Stats debounce tiers           | 1 s/5 s; 7.5 s/20 s; 15 s/30 s | `conversationStats.js` [I]                         |
| Sidebar width                  | 320 px; 360 px at `2xl`        | `ConversationSidebar.vue:54` [V]                   |
| Breakpoints                    | 768 px; 1,024 px               | `dashboard/constants/globals.js:50-51` [V]         |
| Default upload limit           | 40 MB (installation setting)   | `config/installation_config.yml:92-93` [V]         |

**i18n key groups** (`dashboard/i18n/locale/en/`) [I for key names]:

- `chatlist.json` under `CHAT_LIST`: list states (`LOADING`, `LOAD_MORE_CONVERSATIONS`, `EOF`, `FAILED_TO_SEND`, `FETCH_ERROR`); tabs (`TAB_HEADING`, `MENTION_HEADING`, `UNATTENDED_HEADING`); filters and sort (`CHAT_STATUS_FILTER_ITEMS`, `SORT_ORDER_ITEMS`, `CHAT_SORT`); message states (`SENT`, `DELIVERED`, `MESSAGE_READ`, `SENDING`); `UNREAD_COUNT_OVERFLOW`.
- `conversation.json` under `CONVERSATION`: `REPLYBOX` (includes `UNDEFINED_VARIABLES`), `RESOLVE_DROPDOWN`, `FILE_SIZE_LIMIT` (interpolated; [V `fileUploadMixin.js`]), `CONVERSATION_SIDEBAR`, `TRANSLATE_MODAL`, `TYPING`, `ONBOARDING`.
- `CSAT.RATINGS.*`.

**SellerDesk rule.** Write English source strings only and do not import Chatwoot translation files (AGENTS.md §7; translation policy). Chatwoot's use of `replaceInstallationName` was not checked [I].

### 3.14 UX checklist (28 behaviours)

Status key: **V** verified in this pass; **N** from note 09; **C** corrected in §2.

| #   | Behaviour                                                                             | Chatwoot evidence                                                    | Status            | Note for SellerDesk                                                                |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------- |
| 1   | Tabs filter the loaded list client-side                                               | `store/modules/conversations/helpers.js:68` (`applyPageFilters`)     | V                 | Do not apply predicates to a partial list; counts must come from the server (D10). |
| 2   | Status filter defaults to open; options open, resolved, pending, snoozed, all         | `ConversationBasicFilter.vue:41,52-68`                               | V                 | Status is not a main tab (AGENTS.md §7).                                           |
| 3   | 12 sort options limited to account sort options; choice persisted                     | `ConversationBasicFilter.vue` (`SORT_ORDER_ITEMS`)                   | V (persistence I) | Default order `last_message_at desc, id desc` (D10).                               |
| 4   | Pages of 25; next page loads within 100 px                                            | `ChatList.vue:240`; `ConversationList.vue:44`                        | V                 | Keyset pagination (D10).                                                           |
| 5   | Applying an advanced filter replaces the list and resets to page 1                    | `actions.js:670-678`                                                 | V                 |                                                                                    |
| 6   | Folders saved, edited, deleted; leaving resets the list                               | `ChatListHeader.vue`; `customViews.js`                               | I                 | Saved views are native (AGENTS.md §7).                                             |
| 7   | Unread: bold text and badge                                                           | `components-next/…/CardMessagePreview.vue:52-56` (uncapped)          | V, **C4**         | The 9+ cap is in `MessagesView.vue:339-346`. D8 defines unread.                    |
| 8   | Messages marked read after 4,000 ms                                                   | `messageReadActions.js:6-14`                                         | V, **C2**         | The write is immediate; only the local count waits.                                |
| 9   | Opening scrolls to first unread, else bottom                                          | `MessagesView.vue:454-455`                                           | V                 |                                                                                    |
| 10  | Top scroll loads older messages and keeps position                                    | `MessagesView.vue` (threshold I; shrink guard V at `:149-160`)       | V/I               |                                                                                    |
| 11  | Sent message appears at once with a clock, then sent or failed                        | `actions.js:406-436`; `helper/commons.js:46-60`                      | V                 | Optimistic send with rollback (AGENTS.md §5).                                      |
| 12  | Failed message: Retry only for external errors and within one day                     | `MessageError.vue:20-23,50`; `actions.js:61-70`                      | V                 | UI-side failures have no Retry (§3.6). D14 limits retries to explicit user action. |
| 13  | Ticks depend on channel; email and Telegram never double; web widget double when sent | `MessageMeta.vue:56-128`                                             | V                 | Do not port Instagram delivered and read branches before D23 verification.         |
| 14  | Same sender, same minute: grouped; across a minute boundary: not                      | `MessageList.vue:125-144`                                            | V                 |                                                                                    |
| 15  | Avatar only on agent, bot or no-sender messages                                       | `Message.vue` near 629                                               | I                 |                                                                                    |
| 16  | Private notes: lock icon, no tick, broader file types, different send colour          | `MessageMeta.vue:152`; `ReplyBottomPanel.vue`                        | V (colour I)      | Keep distinct from customer notes (AGENTS.md §7; D16).                             |
| 17  | Reply preview click scrolls to original; highlight 1,000 ms                           | `Message.vue:570-575`                                                | V                 |                                                                                    |
| 18  | Typing sent while typing; stops after 4,000 ms idle; remote typing clears after 30 s  | `Editor.vue:127`; `actionCable.js:376`                               | V                 | Typing not exposed (D23).                                                          |
| 19  | Drafts saved per conversation through LocalStorage                                    | `draftMessages.js:37,42`                                             | V                 | Drafts are local (AGENTS.md §5).                                                   |
| 20  | Undefined variables trigger a confirmation                                            | `ReplyBox.vue:980-1001`                                              | V                 |                                                                                    |
| 21  | WhatsApp, Instagram and TikTok multi-message sends confirm                            | `ReplyBox.vue:884-899`                                               | V                 |                                                                                    |
| 22  | Enter sends or inserts a newline per user setting                                     | `useUISettings`                                                      | I                 |                                                                                    |
| 23  | Pasted files attach only when the channel allows the type                             | `ReplyBox.vue` paste; `FileHelper.js`                                | I                 |                                                                                    |
| 24  | Over-limit files rejected                                                             | `fileUploadMixin.js` (`maxSizeFor`); `installation_config.yml:92-93` | V, **C3**         | 40 MB is a setting, capped by channel limits.                                      |
| 25  | Bot handoff banner; 2,500 ms alert window                                             | `ReplyBoxBanner.vue` (I); `actionCable.js:21,153` (V)                | V/I               | Bot-owned pending interacts with D9 (§7 item 10).                                  |
| 26  | Contact history walk; reading mode hides reply until reveal                           | `composables/useContactConversationNavigation.js`                    | I                 | Candidate only.                                                                    |
| 27  | Sidebar static from 768 px (320 px; 360 px at `2xl`); overlay below                   | `ConversationSidebar.vue:29,54`                                      | V                 | The divider-handle design in AGENTS.md §7 differs.                                 |
| 28  | Contact panel sections drag-reorder and remember open or closed                       | `ContactPanel.vue` (I); `package.json:112` (V)                       | V/I               |                                                                                    |

Additional behaviours: reconnect refetches page 1 and syncs the active thread (`ReconnectService.js:46-70`, V); bulk selection covers only the loaded list (I); resolving with missing required attributes opens a modal (I).

### 3.15 Gotchas

1. **Silent send failures.** The caller never sees a send error (`actions.js:401-404`; `ReplyBox.vue:1010-1016`) [V].
2. **Silent store failures.** `toggleStatus`, `assignAgent`, `assignTeam`, mute, unmute and `assignPriority` swallow errors (§3.8) [V]. The UI can show success after a failed call.
3. **No retry for UI-side failures** (§3.6) [I].
4. **Reconnect drops later pages** (`ReconnectService.js:46-70`) [I]. How later pages return is [I].
5. **Missed-message sync is one 100-message request** (`actions.js:248-253`; `message_finder.rb:39-40`) [V].
6. **Minute-bucket grouping** (`MessageList.vue:144`) [V].
7. **Avatars only on the agent side** [I].
8. **Messages with no sender render on the agent side** [I].
9. **Duplicate `referer` filter entries** (`advancedFilterItems/index.js:90,114,179`) [I].
10. **Unused emits:** `ON_MESSAGE_LIST_SCROLL` and `clearSearchInput` [I].
11. **Pagination naming:** `conversationListPagination` contradicts its logic; `hasChatsOnView` is true when the list is empty [I].
12. **No document-title badge** [I].
13. **Reply-to window:** corrected (C1). Not a verified gap.
14. **`getUnreadCount`** returns `[]` with no selected chat and counts loaded messages only (`getters.js:187-196`) [V].
15. **Duplicated retry constants** in `actionCable.js:22-23` and `customViews.js:10-11` [V].
16. **Stray backtick** at `MessageMeta.vue:156` [V]. Build impact not tested.
17. **Status spinner** for unmatched channels, and for WhatsApp messages without `source_id` (§3.6) [V].
18. **`process()` in bulk actions** wraps errors with `new Error(error)` [I].
19. **Enterprise voice events** [ENT — do not copy] are handled in OSS code but emitted by Enterprise features [I].
20. **`@rails/actioncable` 6.1.3** is an old pin; the version is [V]; native compatibility is an open spike [S].

---

## 4. Part B — Feature inventory

Each entry gives what the feature does, where it lives, edition and API availability, gotchas, and the SellerDesk mapping. Priorities are P0, P1, P2 or OOS as defined in AGENTS.md §6. Approaches are **CONSUME** (Chatwoot API through the adapter, D4), **NATIVE** (SellerDesk-owned), or **SKIP**.

### 4.1 Canned responses and WhatsApp templates

- **What it does.** Account-wide snippets with a `short_code` and `content`, inserted with `/` in the composer. Separately, WhatsApp template sends are stored and synced per channel.
- **Where.** `app/models/canned_response.rb` (unique `short_code` per account) [I]; `app/controllers/api/v1/accounts/canned_responses_controller.rb` (`:4-5,35-39`) [V]; routes at `config/routes.rb:178` [I]; UI `components/widgets/conversation/CannedResponse.vue` [V].
- **Edition and API.** OSS. CRUD at `/api/v1/accounts/:id/canned_responses`; no `show` [I]. The index is not paginated; an optional `search` runs ILIKE on `short_code` and `content` [V].
- **Variables.** Client-side resolution (`helper/editorHelper.js`) [I], plus a server-side Liquid pass on every outgoing message, including API sends, before create (`app/models/concerns/liquidable.rb:6`) [V]. Liquid errors are swallowed (`:42`) [V]. A raw `{{` or `{%` in seller text is rendered by Chatwoot [I]. Register spike S16 covers escaping.
- **WhatsApp templates.** Stored as a `message_templates` jsonb on the channel and synced by a job, triggered by `POST …/inboxes/:id/sync_templates` [I]. Sent through `template_params` [I]. Template sends skip Chatwoot's 24-hour check [I; note 11 §1c; D11 relies on this].
- **Gotchas.** No inbox or agent scope; no RBAC on CRUD (D3, D17). Index unpaginated (`:4-5`). Chatwoot does not restrict templates to APPROVED (D17).
- **SellerDesk mapping.** P0. Canned responses: **CONSUME** through the adapter with SellerDesk RBAC and a short TTL cache; variables expanded in SellerDesk before send, not by Chatwoot's Liquid (D17, D14, S16). Templates: **CONSUME** the synced list, APPROVED only (D17); SellerDesk enforces the window server-side (D11).

### 4.2 Contact notes and conversation private notes

- **Contact notes.** `app/models/note.rb`; `app/controllers/api/v1/accounts/contacts/notes_controller.rb`: index is unpaginated (`:4`), create uses `create!` (`:11`), update is non-bang (`:15`) [V], and `note_params` merges `user_id: Current.user.id` (`:30`) [V]. Editing therefore reassigns authorship [I]. There is no `NotePolicy` [I].
- **Private notes.** A message with `private: true`. Not dispatched to the channel (`app/services/base/send_on_channel_service.rb:50`) [I]. Private notes are delivered in `message_created` webhooks as outgoing with `private: true` [I; note 12 claim 5].
- **Edition and API.** OSS. Contact notes at `/contacts/:id/notes`; private notes through message create [I].
- **SellerDesk mapping.** P0. Customer notes: **NATIVE** (D16). Private notes: **CONSUME** as Chatwoot private messages (D4). The UI must distinguish them from customer notes (AGENTS.md §7).

### 4.3 Labels, custom attributes and custom filters

- **Labels.** One shared namespace for conversations and contacts [I]. `POST …/labels` replaces the entire list through `update_labels` (`app/controllers/concerns/label_concern.rb:3`) [V]. No check ties a label string to a `Label` row [I].
- **Custom attribute definitions.** Typed definitions (text, number, currency, percent, link, date, list, checkbox) for conversations, contacts and companies [I]. Contact values are an unvalidated jsonb hash; definitions are not enforced on write [I].
- **Custom filters.** Per-user saved filters, private to the creator, capped at 1,000 per user (`lib/limits.rb:11`) [V].
- **Edition and API.** OSS. `/labels`, `/conversations/:id/labels`, `/contacts/:id/labels`, `/custom_attribute_definitions`, `/custom_filters` [I].
- **Gotchas.** Replace-all label writes need serialised writes per conversation [I]. Contact and conversation labels share one namespace.
- **SellerDesk mapping.** P0 for conversation labels: **CONSUME** with serialised read-modify-write (D4). Customer tags: **NATIVE** (D16). Customer custom fields: **NATIVE** typed columns, validated in SellerDesk. Saved views: **NATIVE** for the four tabs (D10); Chatwoot custom filters are a private power-user reference only.

### 4.4 Automation rules, macros and agent bots

- **Automation rules.** Five event types and about 19 actions [I]. `execution_delay` must be between 10 and 43,200 minutes (`app/models/automation_rule.rb:28`) [V]. Delayed rules require the `delayed_automations` flag, which is off by default (`config/features.yml:274-277`; `automation_rules_controller.rb:53,72-76`) [V]. Captain conditions need `captain_classifier`, also off (`features.yml:284-287`) [V].
- **Macros.** `POST …/macros/:id/execute` enqueues a job with `conversation_ids` matched against `display_id`, and checks `ConversationPolicy#show?` for each conversation (`app/jobs/macros_execution_job.rb:6,19`) [V]. Asynchronous (`head :ok`) [I].
- **Agent bots.** Webhook-only [I]. Assigning a bot clears the human assignee, sets `ai_assignee` and sets the conversation to `pending` (`app/services/conversations/assignment_service.rb:30-46`) [V]. Bot tokens are restricted to an endpoint allowlist and cannot list conversations, read messages or manage inboxes [I; note 06 via note 11].
- **Edition and API.** OSS: `/automation_rules`, `/macros`, `/agent_bots` [I]. Enterprise Captain assistants reuse `ai_assignee` [ENT — do not copy] [I].
- **Gotchas.** An automation's `send_message` is a normal public outgoing message and does not check the 24-hour window. WhatsApp rejects it outside the window (`app/services/whatsapp/send_on_whatsapp_service.rb:15-17`) [I]. `pending` is also the bot-owned state (§7 item 10).
- **SellerDesk mapping.** Automations: **P1**; CONSUME conversation-state rules (labels, assignment, status, webhook to SellerDesk), or NATIVE reminders. No visual builder (P2, AGENTS.md §6). Macros: **OOS** by default (not in AGENTS.md scope); SKIP unless a quick action is wanted. Agent bots and AI handoff: **P2**; SKIP. The register lists AI replies and chatbots as non-goals (doc 10 §4).

### 4.5 Working hours, greeting and out-of-office

- **What it does.** Per-inbox working hours; a greeting sent as a template message on the first incoming message; an out-of-office message when the inbox is closed.
- **Where.** `app/models/concerns/out_of_offisable.rb` [I]; `app/services/message_templates/hook_execution_service.rb` (out-of-office at `:24-35`; `first_message_from_contact?` and greeting at `:37-49`) [V]; inbox timezone default UTC (`app/models/inbox.rb:23`; `db/schema.rb:1420`) [V].
- **Conditions.** Greeting: an incoming message, no earlier outgoing or template message in the conversation, greeting enabled, and a message present (`:37-49`) [V]. Out-of-office: an incoming message, the inbox closed, no public agent message in the last 5 minutes, and no template message today (`:24-35`) [V].
- **Delivery.** Created as outgoing template messages and dispatched through the channel's send service [I]. Enterprise suppresses both while Captain handles the conversation [ENT — do not copy] [I].
- **Gotchas.** The timezone defaults to UTC. Greeting and out-of-office are real messages on every channel with a send service. Meta policy on automated first responses, including on Instagram, was not checked (note 11, unresolved item 8).
- **SellerDesk mapping.** **P1 or SKIP.** D21 pins `greeting_enabled`, `working_hours_enabled` and `csat_survey_enabled` to false at provisioning. Working hours are a SellerDesk settings concern (AGENTS.md §6). If Chatwoot-side hours were ever enabled, the inbox timezone would have to be set explicitly, since it defaults to UTC.

### 4.6 Bulk actions

- **What it does.** Applies status, assignee, team, labels or snooze to many conversations, or deletes or labels contacts in bulk.
- **Where.** `app/controllers/api/v1/accounts/bulk_actions_controller.rb` (`ids: []` permitted at `:80`) [V]. `app/jobs/bulk_actions_job.rb` selects by `display_id` (`:65`) and updates each record with `conversation.update(params)` (`:27-30`) [V].
- **Edition and API.** OSS. `POST /api/v1/accounts/:id/bulk_actions` with `type`, `ids`, `fields`, `labels`, `snoozed_until` and `action_name` [I].
- **Gotchas.** `ids` is not capped. `Limits::BULK_ACTIONS_LIMIT = 100` (`lib/limits.rb:2`) is applied only to the auto-resolve job (`app/jobs/conversations/resolution_job.rb:6`) [V]. Each item is a separate update with its own callbacks [V]. Assignment targets are validated [I].
- **SellerDesk mapping.** P1. **CONSUME** with a SellerDesk-side cap and per-item result reporting (the D6 budget applies to Chatwoot calls). Contact bulk delete is destructive and needs confirmation in the UI (AGENTS.md §9).

### 4.7 Contact import, export, merge, block and mute

- **Import.** `POST /api/v1/accounts/:id/contacts/import` and the `data_imports` resource. Providers: CSV (contacts only), Freshdesk and Intercom (contacts and conversations) [I]. Admin only, behind the `data_import` flag, which is enabled [V `config/features.yml:257-260`; policy I].
- **Export.** Asynchronous CSV job, then an ActiveStorage upload and a notification [I].
- **Merge.** `POST /api/v1/accounts/:id/actions/contact_merge` [I]. Merge moves conversations, messages, contact inboxes and notes to the base contact and destroys the mergee [I]. Labels and `blocked` are not in the merge attribute list [V: `app/actions/contact_merge_action.rb` has no label or tag reference]. Note authorship is preserved [I].
- **Block and mute.** One flag, two names. Mute on a conversation calls `mute!`: it resolves the conversation, sets `contact.blocked = true`, and adds a muted activity message (`app/models/concerns/conversation_mute_helpers.rb:5-10`) [V]. Effects [V]: WhatsApp inbound from a blocked contact is dropped before a conversation is created (`app/services/whatsapp/incoming_message_base_service.rb:43`); new conversations from a blocked contact are created resolved (`app/models/conversation.rb:326-328`); agent notifications are suppressed except mentions (`app/builders/notification_builder.rb:28-29`). Other channels were not traced [I]. Nothing calls a Meta block API [I; note 11 §5f].
- **Edition.** OSS. Enterprise re-points calls on merge and skips SLA for blocked contacts [ENT — do not copy] [I].
- **SellerDesk mapping.** Import and export: **P1, NATIVE** (Chatwoot's importer covers contacts only and has no typed customer fields; D16). Merge: **P1, NATIVE** with tag re-apply, because Chatwoot drops labels (D16). Mute and block: AGENTS.md §7 requires confirming semantics. D21 states Mute is not used. If block is exposed, its side effects (resolve on mute, WhatsApp inbound dropped) need an explicit owner decision.

### 4.8 Search

- **Conversation search.** `app/services/search_service.rb` matches display id, contact name, email, phone, identifier and mail subject with ILIKE. Message content is not searched here [I]. Page size 15 [V `:47,92,96`].
- **Message search.** ILIKE over `messages.content`, limited to the last 90 days (`lib/limits.rb:18-19`) [V], and to the user's inboxes unless the user is an administrator [I].
- **Advanced search.** OpenSearch through Searchkick. Enterprise-only, behind the `advanced_search` flag [ENT — do not copy] [I].
- **Edition and API.** OSS basic search at `/api/v1/accounts/:id/search`, `/search/conversations`, `/search/contacts`, `/search/messages` [I].
- **Gotchas.** Conversation search does not match message text. The 90-day window applies to message search, and SellerDesk must state it to users.
- **SellerDesk mapping.** Conversation search: **P0, NATIVE** over the projection, including phone normalisation and order numbers (D1, D4). Message search: **P1**; NATIVE over the projection, or CONSUME the Chatwoot endpoint as a fallback. Advanced search: **SKIP** ([ENT — do not copy]).

### 4.9 Notifications, push and mentions

- **In-app notifications.** Per-user records with these types: conversation creation, assignment, new message in an assigned or participating conversation, mention, SLA misses (generated only by [ENT — do not copy] SLA code), voice missed call [V `app/models/notification.rb:39-46`]. Retention is one month [I].
- **Push paths.** Three, in order of precedence [V `app/services/notification/push_notification_service.rb:101,117,121`]: direct FCM when `FIREBASE_PROJECT_ID` and `FIREBASE_CREDENTIALS` are set; otherwise the Chatwoot hub relay when `ENABLE_PUSH_RELAY_SERVER` is truthy, which is the default; browser VAPID push for web subscriptions [I]. A separate `apns_voip` type serves call pushes [I].
- **Push content.** The body is `sender: text`, truncated to the first ten words (`app/models/notification.rb:151`) [V]. Through the hub relay, those words leave the server for Chatwoot's hub unless Firebase is configured directly [I].
- **Mentions.** Written in private notes only. Token syntax `mention://user/<id>/<name>` or `mention://team/<id>/<name>`. Team mentions expand to members. Mentioned users become participants and receive notifications [I].
- **Edition and API.** OSS. `/notifications`, `/notification_settings`, `/notification_subscriptions` (`config/routes.rb:398,409`) [V].
- **SellerDesk mapping.** Unread badge: **NATIVE** (D8, D9). Push: **P1, NATIVE** FCM with SellerDesk's own Firebase project, so customer text does not pass through the hub relay (AGENTS.md §4 bars PII in logs). The push privacy stance is not covered by any register decision (§7 item 14). Mentions: **P2, SKIP** (the team model is not specified).

### 4.10 Reports and analytics

- **What it does.** Conversation KPIs and dashboards: summaries by agent, team, inbox, label and channel; conversation traffic; first-response distribution; live counts for open, unattended, unassigned and pending conversations [I].
- **Where.** `config/routes.rb:612-647` (`/api/v2/accounts/:id/...`) [I]; `app/policies/report_policy.rb:2-3` [V]; `app/builders/v2/report_builder.rb:128-137` [V].
- **Admin only.** `ReportPolicy#view?` returns true only for administrators [V]. Agents cannot see reports in OSS. The Enterprise `report_manage` permission under custom roles is [ENT — do not copy] [I].
- **Metrics.** Conversation counts, incoming and outgoing message counts, resolutions, average first-response and resolution times, reply time, bot resolutions and handoffs [I]. Reports are built from raw reporting events. The rollup read path is a TODO (`app/services/reports/data_source.rb:10`) [V].
- **Live pending count.** Unresolved; see C6 [S].
- **Edition and API.** OSS endpoints. The `reporting_events` REST API is [ENT — do not copy] [I].
- **SellerDesk mapping.** Dashboards: **P1**; the minimum dashboard scope is an open product question (AGENTS.md §6). Conversation response and resolution KPIs: **CONSUME** for admin roles, or compute from the projection (D1, D4). Order, payment and stock KPIs: **NATIVE**. [ENT — do not copy] reporting: **SKIP**.

### 4.11 CSAT surveys

- **What it does.** Sends a survey when a conversation resolves, if the inbox has CSAT enabled [V `app/listeners/csat_survey_listener.rb:4-9`]. Delivery order: WhatsApp approved template, then Twilio WhatsApp template, then an in-window input survey, then a "CSAT not sent" activity [I].
- **Response.** A `message_updated` carrying `input_csat` builds the response [V `:11-14`].
- **Edition and API.** OSS. Public survey page and response list [I]. CSAT review notes are premium [ENT — do not copy] [I].
- **SellerDesk mapping.** **SKIP.** Not in AGENTS.md §6–§8. D21 pins `csat_survey_enabled` to false. If wanted later, it is P2 and needs an approved WhatsApp template.

### 4.12 SLA [ENT — do not copy]

- **What it does.** SLA policies, applied SLAs, breach events and notifications [I]. All models, services and controllers sit under `enterprise/` [ENT — do not copy].
- **Route leak.** `config/routes.rb:185` (`sla_policies`) is not guarded by `ChatwootApp.enterprise?`. The same applies to `custom_roles` (`:186`) and `agent_capacity_policies` (`:187`) [V]; `saml_settings` and `audit_logs` are reported the same way [I]. Requests on a CE build are expected to fail, but the runtime response was not exercised [S17].
- **Edition and API.** [ENT — do not copy] premium `sla` flag, disabled by default (`config/features.yml:130-133`) [V].
- **SellerDesk mapping.** **SKIP.** D2 is CE-only, and SLA is not in P0 or P1. Reminders and aging for unanswered customers are SellerDesk-native P1 (AGENTS.md §6). Test the route leak on the CE image (S17).

### 4.13 Captain and AI [ENT — do not copy] (OSS Captain tasks need an OpenAI key)

- **OSS Captain tasks.** `captain_tasks` is enabled by default and not premium (`config/features.yml:242-244`) [V]. Endpoints: rewrite, summarise, reply suggestion and follow-up under `/api/v1/accounts/:id/captain/tasks` [I]. Needs an OpenAI key from installation config or an account hook (`lib/captain/base_task_service.rb`, around lines 199–210) [I]. Models come from `config/llm.yml` through `Llm::FeatureRouter` [I].
- **Label and priority suggestions.** Gated by `captain_classifier`, which is off by default (`features.yml:284-287`) [V]. Calls OpenRouter with `CAPTAIN_OPENROUTER_API_KEY` [I].
- **Enterprise Captain.** Assistants, documents, copilot, MCP servers and custom tools are premium and under `enterprise/` [ENT — do not copy] [I].
- **SellerDesk mapping.** **P2 or OOS** (AGENTS.md §6 "advanced AI/chatbots"; register non-goal, doc 10 §4). **SKIP.** A later reply rewrite would reuse `captain/tasks` with a BYO OpenAI key, and key ownership would need a decision at that point.

### 4.14 Integrations

- **Catalogue.** `config/integration/apps.yml` ids: `webhook`, `dashboard_apps`, `openai`, `stripe`, `linear`, `notion`, `slack`, `dialogflow`, `google_translate`, `dyte`, `shopify`, `leadsquared` [V]. `leadsquared` sits behind `crm_integration`, which is off [I].
- **API.** `/api/v1/accounts/:id/integrations/hooks` and provider controllers [I].
- **SellerDesk mapping.** **SKIP** all except outbound webhooks (D5, D6). Shopify, Stripe, Linear, Notion, Dyte, LeadSquared and Dialogflow are outside AGENTS.md scope, and SellerDesk owns orders.

### 4.15 Campaigns

- **What it does.** One-off broadcasts and ongoing campaigns triggered from the web widget [I]. Inbox types include website, Twilio SMS, SMS and WhatsApp [V `app/models/campaign.rb:93-94`; full list I].
- **Edition and API.** OSS, with the `campaigns` flag enabled [V `config/features.yml:91-93`]. `/api/v1/accounts/:id/campaigns` [I]. Campaign analytics is [ENT — do not copy] [I].
- **SellerDesk mapping.** **P2** for mass campaigns, which AGENTS.md §6 excludes; **SKIP**.

### 4.16 Other channels

- **Inbox creation through the API.** OSS allowlist: `web_widget`, `api`, `email`, `line`, `telegram`, `whatsapp`, `sms` [I; note 12 claim 1]. Enterprise adds `voice` [ENT — do not copy] [I; note 12 claim 1]. Instagram and Facebook channels are created only by OAuth flows [I; note 12 claims 1–2]. TikTok and Twilio also use dedicated flows [I].
- **Gotcha.** `twitter_profile` is not creatable through the inbox API [I].
- **SellerDesk mapping.** WhatsApp and Instagram: **P0** (D23, D12). Email, web widget, Telegram, LINE, SMS, TikTok, Twilio, Facebook Page and the API channel: **OOS** for P0 (D23). Voice calls: [ENT — do not copy], **SKIP**.

### 4.17 Roles, permissions, availability, auto-assignment and teams

- **Roles.** Two roles, `agent` and `administrator` (`app/models/account_user.rb:36`) [I].
- **Conversation visibility.** `ConversationPolicy#show?` allows administrators, agent bots, inbox members and team members [I]. Contacts are account-wide: agents can view the index and any contact [I].
- **Admin only.** Reports (`report_policy.rb:2-3`) [V]; contact import and export; data imports [I].
- **Availability.** `online`, `offline` and `busy`, with `auto_offline` [I]. Presence in Redis: 20 s for agents and 90 s for contacts [I].
- **Auto-assignment.** Round robin with a fair-distribution limit of 5 assignments per 5-minute window per agent (`app/services/auto_assignment/rate_limiter.rb:23,27`) [V]. Gated by `inbox.enable_auto_assignment` (default true) and the `assignment_v2` flag (enabled, `config/features.yml:202-204`) [V]. Capacity-based assignment is [ENT — do not copy] [I].
- **Teams.** `allow_auto_assign` defaults to true; team members see team conversations [I].
- **SellerDesk mapping.** Roles: **CONSUME** membership and **NATIVE** permissions (D3: SellerDesk RBAC is authoritative). Inbox membership: **P0, CONSUME** (D3). Teams: **P1, CONSUME**. Availability: **P1 optional**; no fake presence (AGENTS.md §7). Auto-assignment: pinned off at provisioning (D21), so not used. Capacity assignment: [ENT — do not copy], **SKIP**.

### 4.18 Platform, Application and Client APIs; outbound webhooks

- **Platform API** (`config/routes.rb:679`) [V]. Provisions accounts, users and memberships with a platform app token. Creating a user returns `access_token` and sends no confirmation mail [I; note 12 claim 11]. Token retrieval endpoints exist [I; note 12 claim 11]. The `account_users` add path bypasses the agent licence check [I; note 12 claim 11].
- **Application API** (`/api/v1/accounts/:id/...`) with a user access token [I]. One user token is valid for every account that user belongs to (register D3, marked [V] there).
- **Agent-bot tokens** are limited to an endpoint allowlist and cannot list conversations, read messages or manage inboxes [I; note 06 via note 11]. They are not a SellerDesk principal.
- **Client API** (`namespace :public`, `config/routes.rb:705`) [V] serves widgets and inbox clients. It is not an administrative channel [I].
- **Outbound webhooks** (account and inbox, `config/routes.rb:463`) [V]. Signature `sha256=HMAC(secret, "<timestamp>.<body>")` [I; note 12 claim 4]. No HTTP retry; default timeout 5 s, configurable [I; note 12 claim 4]. Payloads are rebuilt when the job runs [I; note 12 claim 4]. Conversation payloads embed `contact_inbox.pubsub_token` [I; note 12 claim 5f]. Inbox events embed channel secrets when `ENABLE_INBOX_EVENTS` is set [I; note 12 claim 5g]. The delivery id is not a dedupe key [I; note 12 claim 4]. D5 and D6 cover all of this.
- **SellerDesk mapping.** Use the Application API with a dedicated service identity (D3). Receive events through a SellerDesk-owned receiver with durable receipt and reconciliation (D5, D6, D15). Do not use agent-bot tokens for reads.

---

## 5. Summary table

Priority: P0, P1, P2 or OOS (AGENTS.md §6). Approach: CONSUME (Chatwoot API through the adapter), NATIVE (SellerDesk-owned), SKIP. Edition: OSS or [ENT — do not copy].

| #   | Feature                                                | Edition                              | Chatwoot API                                             | Priority          | Approach                                   | Decision refs              |
| --- | ------------------------------------------------------ | ------------------------------------ | -------------------------------------------------------- | ----------------- | ------------------------------------------ | -------------------------- |
| 1   | Canned responses                                       | OSS                                  | CRUD; index unpaginated                                  | P0                | CONSUME with RBAC and cache                | D17, D4                    |
| 2   | Variable rendering (`{{ }}`)                           | OSS                                  | Liquid on every outgoing message                         | P0                | Expand in SellerDesk; escape Liquid        | D14 (S16), D17             |
| 3   | WhatsApp templates (sync, send)                        | OSS                                  | `message_templates`, `sync_templates`, `template_params` | P0                | CONSUME; APPROVED only                     | D17, D11                   |
| 4   | Messaging window (`can_reply`)                         | OSS                                  | `can_reply` field                                        | P0                | SellerDesk enforces server-side            | D11                        |
| 5   | Customer notes                                         | OSS                                  | `/contacts/:id/notes`                                    | P0                | NATIVE                                     | D16                        |
| 6   | Conversation private notes                             | OSS                                  | messages with `private: true`                            | P0                | CONSUME                                    | D4                         |
| 7   | Conversation labels                                    | OSS                                  | `/conversations/:id/labels` (replace-all)                | P0                | CONSUME with serialised writes             | D4                         |
| 8   | Customer tags                                          | OSS                                  | none separate from labels                                | P0                | NATIVE                                     | D16                        |
| 9   | Custom attribute definitions                           | OSS                                  | `/custom_attribute_definitions`                          | P1                | NATIVE typed fields                        | D16                        |
| 10  | Custom filters (saved views)                           | OSS                                  | `/custom_filters`, private per user                      | P1                | NATIVE for the four tabs                   | D10                        |
| 11  | Automation rules                                       | OSS                                  | `/automation_rules`                                      | P1                | CONSUME, or NATIVE reminders               | D9 (pending)               |
| 12  | Macros                                                 | OSS                                  | `/macros/:id/execute` by display id                      | OOS               | SKIP                                       | —                          |
| 13  | Agent bots and AI handoff                              | OSS                                  | `/agent_bots` (webhook only)                             | P2                | SKIP                                       | D9 (bot rule)              |
| 14  | Working hours                                          | OSS                                  | inbox fields                                             | P1                | NATIVE setting                             | D21                        |
| 15  | Greeting and out-of-office                             | OSS                                  | inbox fields                                             | P1 or OOS         | SKIP unless wanted                         | D21                        |
| 16  | Bulk conversation actions                              | OSS                                  | `/bulk_actions`, uncapped `ids`                          | P1                | CONSUME with a cap                         | D6                         |
| 17  | Bulk contact actions                                   | OSS                                  | `/bulk_actions` (contact type)                           | P1                | NATIVE or CONSUME                          | D16                        |
| 18  | Contact import (CSV)                                   | OSS, admin                           | `/contacts/import`                                       | P1                | NATIVE                                     | D16                        |
| 19  | Contact export                                         | OSS                                  | `/contacts/export`                                       | P1                | NATIVE                                     | D16                        |
| 20  | Contact merge                                          | OSS ([ENT — do not copy] adds calls) | `/actions/contact_merge`                                 | P1                | NATIVE with tag re-apply                   | D16                        |
| 21  | Mute and block                                         | OSS                                  | `/mute`, `contacts.blocked`                              | P1 (decision)     | No mute; block only after a decision       | D21                        |
| 22  | Conversation search                                    | OSS                                  | `/search/conversations` (15 per page)                    | P0                | NATIVE over the projection                 | D1, D4                     |
| 23  | Message search                                         | OSS                                  | `/search/messages` (90 days)                             | P1                | NATIVE, or CONSUME                         | D1                         |
| 24  | Advanced search (OpenSearch)                           | [ENT — do not copy]                  | if enabled                                               | OOS               | SKIP                                       | D2                         |
| 25  | In-app notifications                                   | OSS                                  | `/notifications`                                         | P0 (badge NATIVE) | NATIVE badge                               | D8, D9                     |
| 26  | Push                                                   | OSS                                  | `/notification_subscriptions`                            | P1                | NATIVE FCM                                 | not in D1–D24 (§7 item 14) |
| 27  | Mentions                                               | OSS                                  | text in private notes                                    | P2                | SKIP                                       | —                          |
| 28  | Reports (conversation KPIs)                            | OSS, admin only                      | `/api/v2/accounts/:id/reports/*`                         | P1                | CONSUME for admins; NATIVE for orders      | D1                         |
| 29  | Reporting events API                                   | [ENT — do not copy]                  | [ENT — do not copy] only                                 | OOS               | SKIP                                       | D2                         |
| 30  | CSAT surveys                                           | OSS                                  | auto-send on resolve                                     | OOS               | SKIP                                       | D21                        |
| 31  | SLA policies                                           | [ENT — do not copy]                  | routes present in CE                                     | OOS               | SKIP                                       | D2 (S17)                   |
| 32  | Captain tasks                                          | OSS (BYO key)                        | `/captain/tasks/*`                                       | P2                | SKIP                                       | doc 10 §4                  |
| 33  | Label and priority suggestions                         | OSS, flag off                        | `/suggestions/*`                                         | P2                | SKIP                                       | —                          |
| 34  | Captain assistants, copilot                            | [ENT — do not copy]                  | [ENT — do not copy] only                                 | OOS               | SKIP                                       | D2                         |
| 35  | Integrations catalogue                                 | OSS                                  | `/integrations/hooks`                                    | OOS               | SKIP                                       | —                          |
| 36  | Outbound webhooks                                      | OSS                                  | `/webhooks`                                              | P0 (ingestion)    | CONSUME plus SellerDesk receiver           | D5, D6, D15                |
| 37  | Campaigns (one-off)                                    | OSS                                  | `/campaigns`                                             | P2                | SKIP                                       | —                          |
| 38  | Campaigns (ongoing, web)                               | OSS                                  | `/campaigns`                                             | OOS               | SKIP                                       | D23                        |
| 39  | Campaign analytics                                     | [ENT — do not copy]                  | [ENT — do not copy] only                                 | OOS               | SKIP                                       | D2                         |
| 40  | Help center                                            | OSS                                  | `/portals`                                               | OOS               | SKIP                                       | —                          |
| 41  | Email channel                                          | OSS                                  | inbox                                                    | OOS               | SKIP                                       | D23                        |
| 42  | Telegram, LINE, SMS, TikTok, Twilio, Facebook Page     | OSS                                  | inbox, some OAuth                                        | OOS               | SKIP                                       | D23                        |
| 43  | Web widget and API channel                             | OSS                                  | inbox                                                    | OOS               | SKIP                                       | D23                        |
| 44  | Voice calls                                            | [ENT — do not copy]                  | [ENT — do not copy] only                                 | OOS               | SKIP                                       | D2                         |
| 45  | Roles (agent, administrator)                           | OSS                                  | account user role                                        | P0                | CONSUME membership; NATIVE permissions     | D3                         |
| 46  | Custom roles                                           | [ENT — do not copy]                  | [ENT — do not copy] only                                 | P1 if needed      | NATIVE                                     | D2                         |
| 47  | Inbox membership and teams                             | OSS                                  | `inbox_members`, `/teams`                                | P0 / P1           | CONSUME                                    | D3                         |
| 48  | Agent availability                                     | OSS                                  | `availability`                                           | P1 optional       | CONSUME, low priority                      | AGENTS.md §7               |
| 49  | Round-robin auto-assignment                            | OSS                                  | inbox config                                             | P1 (pinned off)   | SKIP at launch                             | D21                        |
| 50  | Capacity-based assignment                              | [ENT — do not copy]                  | none                                                     | OOS               | SKIP                                       | D2                         |
| 51  | Conversation status (open, resolved, pending, snoozed) | OSS                                  | status field                                             | P0                | CONSUME                                    | D10, D9                    |
| 52  | Conversation priority                                  | OSS                                  | priority field                                           | P1                | CONSUME                                    | D10                        |
| 53  | Unread (per conversation, shared)                      | OSS                                  | `unread_count`, `agent_last_seen_at`                     | P0                | NATIVE per-member cursor                   | D8                         |
| 54  | Platform, Application and Client APIs                  | OSS                                  | see §4.18                                                | P0                | CONSUME (Application); Client API not used | D3                         |

---

## 6. What AGENTS.md requires that Chatwoot does not provide

Each item was checked against the code cited in Part B. "Missing" means there is no equivalent in the Chatwoot API or code.

| AGENTS.md requirement                                                                    | Chatwoot status                   | Evidence and note                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Per-user unread**, independent of status (§7)                                          | **Missing**                       | One shared `agent_last_seen_at` cursor per conversation, plus an assignee cursor. "Mark unread" moves the shared cursor backward for everyone [I; register D8 cites `conversations_controller.rb:113-155`]. Per-user alerts are notifications, not unread state. |
| **Needs Action** flag or view (§7)                                                       | **Missing**                       | No status, label or column for it [I, grep of `app`, `enterprise/app` and `lib`]. `waiting_since` and `first_reply_created_at` exist, but they are not an action flag and are cleared silently on resolve (register D9; [I; note 12 claim 9]).                   |
| **Customer tags distinct from conversation labels** (§7)                                 | **Missing** as a separate concept | Contact and conversation labels share one `labels` namespace [I, `labelable.rb`]. `POST labels` replaces the list [V `label_concern.rb:3`].                                                                                                                      |
| **Order cards in the thread** (§7, §8)                                                   | **Missing**                       | No product or order content type. The `content_type` enum has `cards`, `form`, `input_select`, `article` and `integrations`. WhatsApp Cloud special-cases only `input_select` [I, `whatsapp_cloud_service.rb:7`].                                                |
| **Commerce stats in the customer panel** (total orders, total spent, recent orders) (§7) | **Missing**                       | Chatwoot has no order or money data [I]. SellerDesk-owned.                                                                                                                                                                                                       |
| Product sharing and Create Order from chat (§7, §8)                                      | **Missing**                       | Same as order cards: no commerce content type.                                                                                                                                                                                                                   |
| Search within a chat (§7, planned)                                                       | **Missing**                       | Only account-wide message search over 90 days. `conversations#search` filters the list, not message text [I].                                                                                                                                                    |
| "All" includes resolved and snoozed (§7, decision)                                       | **Differs**                       | Chatwoot's default conversation list is `status=open` [I; note 12 claim 12]. D10 defines All as every status.                                                                                                                                                    |
| Non-admin dashboards (§6 P1 dashboards)                                                  | **Missing**                       | Reports are admin-only [V `report_policy.rb:2-3`]. The custom-role `report_manage` permission is [ENT — do not copy].                                                                                                                                            |
| Order, payment, stock and invoice KPIs (§6, §8)                                          | **Missing**                       | SellerDesk-native.                                                                                                                                                                                                                                               |
| Granular roles beyond admin and agent (§6)                                               | **[ENT — do not copy] only**      | Custom roles are premium [I].                                                                                                                                                                                                                                    |
| Push without customer text leaving the vendor (§4, §7)                                   | **Not by default**                | The push body carries the first ten words; the hub relay is used unless Firebase is configured [V `notification.rb:151`; `push_notification_service.rb:117,121`].                                                                                                |
| Expired-window state with approved-template action (§7)                                  | **Partly**                        | `can_reply` and template sends exist. Chatwoot does not enforce the window for Instagram [I; note 12 claim 8].                                                                                                                                                   |
| Failed-send retry with explicit user action (§5, §7)                                     | **Partly**                        | Retry only for external errors, within one day, and only in the UI-visible case (§3.6) [V].                                                                                                                                                                      |

---

## 7. Implications for SellerDesk

Each point is a fact from Parts A and B, with the decision it bears on. These are not new decisions. Where the register does not yet cover a point, it is marked as an open item for the register owner.

1. **Pure logic is separable from components.** `filterHelpers.js` and `helpers.js` are predicates with specs, and the matcher is described in §3.9. This bears on D1, where the projection is the canonical model for UI, filters and realtime, and Chatwoot is the engine. Whether to port or reimplement the matcher is for the register owner.
2. **Tab predicates belong on the server.** Chatwoot's tabs run over the loaded list only (`helpers.js:68`), so counts from a partial page would be wrong. D10 defines keyset-paginated lists and tab semantics. D10 does not specify how tab counts are computed; that is an open item for the register owner. The predicates could serve as parity tests; whether they do is for the register owner.
3. **The Chatwoot status-tick gate does not transfer.** The WhatsApp sent tick requires `source_id` (`MessageMeta.vue:72`). Chatwoot writes `source_id` only after a successful provider send (`whatsapp/send_on_whatsapp_service.rb:50,55`), and writing it on a request suppresses the send (§3.6; [I; note 12 claim 7]). D14 says SellerDesk never sets `source_id`, and D23 takes delivery ticks from provider status only.
4. **Instagram ticks.** Chatwoot shows delivered and read ticks for Instagram (`MessageMeta.vue`, Instagram branches). D23 limits Instagram to `sent` until verified. Until the verification D23 requires is done, those branches are not used.
5. **D11 puts window enforcement server-side for both channels.** The UI locks the WhatsApp editor from `can_reply` (`ReplyBox.vue:536-541`), but Chatwoot does not stop an Instagram send (`ReplyBox.vue:243-249`; [I; note 12 claim 8]). D11 requires SellerDesk to block free-form sends before calling Chatwoot.
6. **Liquid and variables.** Chatwoot renders Liquid on every outgoing message, including API sends (`liquidable.rb:6,38`). Client-side expansion is a separate pass (§3.7). D17 puts expansion in SellerDesk, and D14 leaves the escaping approach to spike S16.
7. **Error paths are not portable.** The un-awaited send dispatch and the empty catch blocks (§3.7, §3.8, §3.15) are not a model for SellerDesk. AGENTS.md §5 requires meaningful errors and no caching of errors as data; §7 requires explicit failure states. No register ID covers error handling in ports (open item).
8. **Reconnect design.** Chatwoot's reconnect replaces the list with page 1 and syncs at most 100 messages (§3.5). This is the failure shape D6 and D7 design against: lost events are harmless because clients refetch and the reconciler runs. The 3-hour reload is web-specific. How a native client detects reconnects is not in the register (open item; AGENTS.md §5 applies).
9. **Unread and Needs Action are SellerDesk-native.** Chatwoot's `getUnreadCount` counts loaded messages (`getters.js:187-196`), and its cursor is shared. D8 and D9 do not use these inputs, and D9 treats `waiting_since` as a cross-check only.
10. **Bot-owned pending is in the Needs Action predicate.** Chatwoot sets a conversation to `pending` when a bot is assigned (`assignment_service.rb:30-46`), and D9 includes `pending` in `needs_action`. A bot-owned conversation can therefore appear in Needs Action. D9's ⚑ bot-reply rule is where this must be settled (open item for the register owner).
11. **Mute and block.** Chatwoot's mute resolves the conversation, blocks the contact and drops WhatsApp inbound (§4.7). D21 says Mute is not used. If block is exposed, its side effects need an explicit owner decision, and AGENTS.md §7 requires confirming semantics first.
12. **Drafts, typing and presence.** Chatwoot's drafts are local LocalStorage (§3.4), which matches AGENTS.md §5. No register ID covers drafts (open item). Typing is not exposed in SellerDesk (D23), and no fake presence is shown (AGENTS.md §7).
13. **Search reads from the projection.** Chatwoot's search endpoints are not the read path. D1 and D4 put reads in the projection. Whether Chatwoot message search is ever a fallback is for the register owner.
14. **Push privacy is not in the register.** The push body contains the first ten words of customer text, and the default path uses Chatwoot's hub relay (§4.9). AGENTS.md §4 bars PII in logs. No decision covers push. This needs an owner before P1 push work starts (open item).
15. **Reports and the live pending count.** Chatwoot reports are admin-only and conversation-only (§4.10). The live `pending` count is unresolved between static reading and the spec (C6). Do not cite Chatwoot's pending figure until the live-report probe runs [S]. The minimum dashboard scope is an open product question (AGENTS.md §6).
16. **Edition and route leak.** D2 chooses CE, but enterprise-only routes are drawn in the unguarded scope (C12). S17 must confirm how those routes respond on the CE image before any "not available" UI is designed around them.
17. **Automations.** The automation layer's `send_message` ignores the 24-hour window, and delayed rules need a flag that is off by default (§4.4). The register's non-goals exclude the automation builder (register §4). Automation rules stay P1, CONSUME or NATIVE reminders (§4.4).
18. **Bulk actions need a cap.** Chatwoot's bulk endpoint has no `ids` cap and updates one record at a time (§4.6). The D6 budget applies to Chatwoot calls. The cap and per-item result reporting proposed in §4.6 are for the register owner to confirm.
19. **Customer data.** Chatwoot's contact notes overwrite authorship on edit and have no role check (§4.2). Its merge drops labels (§4.7). Its custom attributes are unvalidated (§4.3). D16 keeps customers, tags and notes SellerDesk-native, which these facts support.
20. **Platform provisioning and identity.** Platform membership adds skip the licence check, and a user token spans every account that user belongs to (§4.18). D3 covers identity separation. D2 notes that account limits are not enforced in CE; whether SellerDesk enforces its own plan limits is for the register owner.
21. **Settings to pin.** D21 pins greeting, working hours, CSAT and auto-assignment off. This inventory confirms that greeting and out-of-office send real messages and that auto-assignment causes assignment side effects (§4.5, §4.17). Pinning them is consistent with the evidence.
22. **Components are behaviour specs only.** Chatwoot's Vue components use Tailwind and the Chatwoot design system and should not be copied (§3.11 row 35). Design tokens and the divider-handle layout follow AGENTS.md §7 and D19, not Chatwoot.

---

## Evidence index

Paths are relative to the Chatwoot checkout unless marked. Tags as in §1. `dashboard/` means `app/javascript/dashboard/` and `shared/` means `app/javascript/shared/`.

| Ref | Claim                                                                                        | Location                                                                                                                                                                     | Tag |
| --- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| E1  | Reply-to window keyed on message id                                                          | `dashboard/components-next/message/MessageList.vue:88-112`; `app/finders/message_finder.rb:50-53`                                                                            | V   |
| E2  | Mark-read immediate; local commit after 4 s                                                  | `dashboard/store/modules/conversations/actions/messageReadActions.js:6-14`                                                                                                   | V   |
| E3  | Default upload limit is an installation setting                                              | `config/installation_config.yml:92-93`; `shared/helpers/FileHelper.js:4`; `dashboard/mixins/fileUploadMixin.js`                                                              | V   |
| E4  | Card unread badge uncapped; thread 9+ cap                                                    | `dashboard/components-next/Conversation/ConversationCard/CardMessagePreview.vue:52-56`; `dashboard/components/widgets/conversation/MessagesView.vue:339-346`                 | V   |
| E5  | Live pending count conflict                                                                  | `app/builders/v2/report_builder.rb:128-137`; `spec/controllers/api/v2/accounts/live_reports_controller_spec.rb:31,48`                                                        | V   |
| E6  | Un-awaited send dispatch                                                                     | `dashboard/store/modules/conversations/actions.js:401-436`; `dashboard/components/widgets/conversation/ReplyBox.vue:1010-1016`                                               | V   |
| E7  | Silent store actions                                                                         | `actions.js:319,346,362,624,633,703`                                                                                                                                         | V   |
| E8  | Status-tick gate and channel matrix                                                          | `dashboard/components-next/message/MessageMeta.vue:44-136`                                                                                                                   | V   |
| E9  | Retry rules and error gating                                                                 | `MessageError.vue:20-23,50`; `actions.js:61-70,413-415`; `Message.vue:653-656`                                                                                               | V   |
| E10 | Minute-bucket grouping                                                                       | `dashboard/components-next/message/MessageList.vue:125-144`                                                                                                                  | V   |
| E11 | Pending message builder                                                                      | `dashboard/helper/commons.js:46-60`                                                                                                                                          | V   |
| E12 | Missed-event sync capped at one 100-message request                                          | `actions.js:248-253`; `app/finders/message_finder.rb:39-40`                                                                                                                  | V   |
| E13 | Reconnect: 3-hour reload; replace with page 1                                                | `dashboard/helper/ReconnectService.js:9,39-70`                                                                                                                               | V   |
| E14 | Realtime event map (33 events)                                                               | `dashboard/helper/actionCable.js:42-76`                                                                                                                                      | V   |
| E15 | Realtime throttles and windows                                                               | `actionCable.js:20-28,153,376`; `customViews.js:10-14`; `shared/helpers/BaseActionCableConnector.js:3-4,74`                                                                  | V   |
| E16 | Messaging window UI logic                                                                    | `ReplyBox.vue:243-256,536-541,566-574`                                                                                                                                       | V   |
| E17 | Canned menu trigger                                                                          | `dashboard/components/widgets/WootWriter/Editor.vue:14,263`                                                                                                                  | V   |
| E18 | Voice recorder flag and lamejs                                                               | `ReplyBottomPanel.vue:194`; `WootWriter/utils/audioConversionUtils.js:1,79`                                                                                                  | V   |
| E19 | Markdown options                                                                             | `shared/helpers/MessageFormatter.js:69-78`                                                                                                                                   | V   |
| E20 | Typing constant and utility import                                                           | `WootWriter/Editor.vue:74,127,189`                                                                                                                                           | V   |
| E21 | Draft storage                                                                                | `dashboard/store/modules/draftMessages.js:37,42`                                                                                                                             | V   |
| E22 | Unread getter                                                                                | `dashboard/store/modules/conversations/getters.js:187-196`                                                                                                                   | V   |
| E23 | Applied filters reset to page 1                                                              | `dashboard/store/modules/conversations/actions.js:670-678`                                                                                                                   | V   |
| E24 | Tab and filter exports                                                                       | `store/modules/conversations/helpers.js:40,57,68,104,219`; `helpers/filterHelpers.js:526`                                                                                    | V   |
| E25 | Breakpoints and sidebar                                                                      | `dashboard/constants/globals.js:50-51`; `dashboard/components/widgets/conversation/ConversationSidebar.vue:29,54`                                                            | V   |
| E26 | Keyboard bindings                                                                            | `useChatListKeyboardEvents.js:49,53`; `widgets/ChatTypeTabs.vue:33`; `useSidebarKeyboardShortcuts.js:18-33`; `MessagesView.vue:146-147`; `buttons/ResolveAction.vue:142-156` | V   |
| E27 | Frontend dependency pins                                                                     | `package.json:37,42,44,55,67,75-77,85,88-89,98,103,106,112,115`                                                                                                              | V   |
| E28 | Root licence (MIT outside enterprise/)                                                       | `LICENSE:5-8`; `enterprise/LICENSE`                                                                                                                                          | V   |
| E29 | Enterprise detection switch                                                                  | `lib/chatwoot_app.rb:14-17`                                                                                                                                                  | V   |
| E30 | Enterprise route guards and the unguarded scope                                              | `config/routes.rb:59,185-187,211`                                                                                                                                            | V   |
| E31 | Feature flags                                                                                | `config/features.yml:91-93,130-133,202-204,242-244,257-260,274-277,284-287`                                                                                                  | V   |
| E32 | Canned responses index and search                                                            | `app/controllers/api/v1/accounts/canned_responses_controller.rb:4-5,35-39`                                                                                                   | V   |
| E33 | Liquid on outgoing messages                                                                  | `app/models/concerns/liquidable.rb:6,38,42`                                                                                                                                  | V   |
| E34 | Notes: author overwrite on edit                                                              | `app/controllers/api/v1/accounts/contacts/notes_controller.rb:11,15,30`                                                                                                      | V   |
| E35 | Labels replace the whole list                                                                | `app/controllers/concerns/label_concern.rb:3`                                                                                                                                | V   |
| E36 | Custom filters limit                                                                         | `lib/limits.rb:11`                                                                                                                                                           | V   |
| E37 | Automation delay range and flag gate                                                         | `app/models/automation_rule.rb:28`; `app/controllers/api/v1/accounts/automation_rules_controller.rb:53,72-76`                                                                | V   |
| E38 | Macro execution by display id, policy check                                                  | `app/jobs/macros_execution_job.rb:6,19`                                                                                                                                      | V   |
| E39 | Agent-bot handoff sets pending                                                               | `app/services/conversations/assignment_service.rb:30-46`                                                                                                                     | V   |
| E40 | Greeting and out-of-office conditions                                                        | `app/services/message_templates/hook_execution_service.rb:24-49`                                                                                                             | V   |
| E41 | Inbox timezone default UTC                                                                   | `app/models/inbox.rb:23`; `db/schema.rb:1420`                                                                                                                                | V   |
| E42 | Bulk endpoint ids uncapped; per-record updates                                               | `app/controllers/api/v1/accounts/bulk_actions_controller.rb:80`; `app/jobs/bulk_actions_job.rb:27-30,65`                                                                     | V   |
| E43 | Bulk cap used only by auto-resolve                                                           | `lib/limits.rb:2`; `app/jobs/conversations/resolution_job.rb:6`                                                                                                              | V   |
| E44 | Contact merge has no label handling                                                          | `app/actions/contact_merge_action.rb`                                                                                                                                        | V   |
| E45 | Mute sets blocked and resolves                                                               | `app/models/concerns/conversation_mute_helpers.rb:5-10`                                                                                                                      | V   |
| E46 | Blocked-contact effects                                                                      | `app/services/whatsapp/incoming_message_base_service.rb:43`; `app/models/conversation.rb:326-328`; `app/builders/notification_builder.rb:28-29`                              | V   |
| E47 | Search page size and message window                                                          | `app/services/search_service.rb:47,92,96`; `lib/limits.rb:18-19`                                                                                                             | V   |
| E48 | Notification types and push body truncation                                                  | `app/models/notification.rb:39-46,151`                                                                                                                                       | V   |
| E49 | Push path selection                                                                          | `app/services/notification/push_notification_service.rb:101,117,121`                                                                                                         | V   |
| E50 | Report access is admin only                                                                  | `app/policies/report_policy.rb:2-3`                                                                                                                                          | V   |
| E51 | CSAT trigger and response                                                                    | `app/listeners/csat_survey_listener.rb:4-14`                                                                                                                                 | V   |
| E52 | Auto-assignment fair-distribution default                                                    | `app/services/auto_assignment/rate_limiter.rb:23,27`                                                                                                                         | V   |
| E53 | Integration catalogue ids                                                                    | `config/integration/apps.yml`                                                                                                                                                | V   |
| E54 | Campaign inbox types (partial)                                                               | `app/models/campaign.rb:93-94`                                                                                                                                               | V   |
| E55 | WhatsApp send sets `source_id` after send                                                    | `app/services/whatsapp/send_on_whatsapp_service.rb:50,55`                                                                                                                    | V   |
| E56 | Platform, client and webhook route namespaces                                                | `config/routes.rb:463,679,705`                                                                                                                                               | V   |
| E57 | Claims re-derived in note 12 and used in Part B (claims 1, 2, 4, 5f, 5g, 6, 7, 8, 9, 11, 12) | `tmp/sellerdesk-research/12-verification.md`                                                                                                                                 | I   |
| E58 | Note claims carried without re-reading (note 09 §§3.5–8, note 11 §§1–10)                     | `tmp/sellerdesk-research/09-dashboard-frontend.md`; `tmp/sellerdesk-research/11-secondary-features.md`                                                                       | I   |
| E59 | Register decisions and spikes                                                                | `docs/unified-inbox/10-architecture-decisions.md` (§0, §2, §5)                                                                                                               | V   |
