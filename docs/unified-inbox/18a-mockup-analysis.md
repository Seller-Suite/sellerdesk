# 18a — Unified Inbox mockup analysis

> Status: PLAN reference. Source: the desktop "Unified Inbox" mockup supplied with the request (≈1672×941 viewport). AGENTS.md §1: mockups are **visual references, not executable specifications**; sample names, prices and dates are illustrative; not every visible control is a confirmed capability.
> Companion to `18-frontend-spec.md`. Decisions referenced: D8–D11, D16, D17, D19, D23 in `10-architecture-decisions.md`.

## 1. What the mockup shows (element inventory)

**A. Left application sidebar (~270 px)**

- Brand mark "SellerDesk"; **workspace selector** card ("The Linen Boutique — Business Workspace", chevron).
- Nav: Overview · **Unified Inbox** (active, pill badge **24**) · Orders · Products & Inventory · Customers · Invoices & Payments · Automations · Reports & Analytics · Settings.
- Bottom **promo card** ("Grow your business with SellerDesk — manage conversations, orders, inventory and payments — all in one place") with illustration.

**B. Page header**

- Title "Unified Inbox"; subtitle "Manage your Instagram and WhatsApp conversations in one place."
- Top right: notification **bell** (unread dot) and an **account chip** ("SD — SellerDesk Team ▾").

**C. Conversation list (~390 px)**

- Tabs as pills with count chips: **All 124** (selected, solid lavender) · Unread 24 · Needs Action 16 · Resolved 84.
- Search field "Search conversations…" + **filter** icon button (sliders).
- Rows: avatar (photo; some with a **green presence dot**), **channel glyph** beside the name (Instagram / WhatsApp), name (bold), time at right, one-line preview with ellipsis, **unread badge** (lavender circle). Selected row has a lavender tint and border.
- Sample rows: Priya Sharma (IG · 10:24 AM · "Do you have this kurta in size M?…" · 3 · selected), Rohit Verma (WA · 9:56 AM · "When will my order be shipped?" · 1), Neha Gupta (IG · 9:21 AM · "Can you share the color options?"), Arjun Mehta (WA · Yesterday · "I'd like to place an order for 2 pieces." · 2), Sneha Iyer (IG · Yesterday · "Is this available in XL?"), Karan Desai (WA · Yesterday · "Payment done. Please confirm."), Meera Nair (IG · Jan 15 · "Do you have a matching dupatta?"), Vikram Rao (WA · Jan 15 · "I want to return my last order.").

**D. Chat pane (centre)**

- Header: avatar with Instagram badge, **name**, sub-line "Instagram • @priya.sharma"; right: primary **Create Order** button (cart icon, lavender tonal).
- Thread: day separator "Today"; incoming text (10:12) → incoming **image** (product photo, 10:13) → outgoing text with price/material/colours (10:18, **✓✓**) → incoming "Perfect! I'd like to order the Purple one in size M. Can you share the invoice?" (10:24) → outgoing **Order Draft card** (thumbnail, "Order Draft" tag, "Cotton Printed Kurta", Size M · Colour Purple · Qty 1, ₹1,499, Total ₹1,499) followed by text "I've created the order draft. Please confirm and I'll share the invoice for payment. 😊" (10:26, **✓✓**).
- Composer: emoji · attachment (paperclip) · image · **lightning** (quick replies) · text field "Type a message…" · circular lavender **send** button.

**E. Customer panel (~330 px, shown open)**

- Avatar, name, "Customer since Jan 2025".
- Contact rows with **copy** icons: phone, email, location (Bengaluru, Karnataka).
- Stat tiles: **3 Orders** · **₹4,997 Total Spent** · **Jan 2025 Customer Since**.
- **Tags** chips with remove (×): VIP · Repeat Customer · Kurta.
- **Recent Order** + "View All": thumbnail, `#SD-1028`, status chip "Delivered", ₹1,999, date, chevron.
- **Customer Notes** + "+ Add Note": yellow-tint card "Prefers cotton and comfortable ethnic wear. Likely to order again." — "Jan 15, 2025 · Internal Note".

**Design language:** white surfaces, soft lavender/purple accents, rounded cards, restrained borders/shadows, outgoing bubbles lavender-tinted, incoming neutral, channel glyph colours (Instagram gradient, WhatsApp green). Per AGENTS.md §9 do **not** derive tokens from pixels: define shared tokens in `@repo/theme` and validate against the reference.

## 2. Conflicts with AGENTS.md (resolved by this plan)

| #   | Mockup                                                    | AGENTS.md rule                                                                                                                                                          | Resolution                                                                                                                                                   |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Sidebar promo card                                        | §6 "remove permanent marketing/promotional cards"                                                                                                                       | **Omit**                                                                                                                                                     |
| 2   | Green presence dots                                       | §7 "No fake presence" (no provider presence signal exists)                                                                                                              | **Omit**                                                                                                                                                     |
| 3   | ✓✓ ticks on every outgoing message                        | §7 "delivery state only from reliable provider data"; no fake read receipts                                                                                             | Ticks from `delivery_status` only; Instagram shows **sent only** (D23); `failed` shows retry                                                                 |
| 4   | Customer panel permanently open, no handle                | §7 divider-handle design: open = right-facing collapse chevron on the divider; closed = panel fully hidden + left-facing reopen chevron on the right edge; no icon rail | Implement the divider handle exactly                                                                                                                         |
| 5   | "Automations", "Reports & Analytics" in nav               | §6 "Growth … only expose when available"                                                                                                                                | Hidden until built                                                                                                                                           |
| 6   | Bell + account chip in page header                        | §6 account control at sidebar bottom; notifications are P1                                                                                                              | No fake bell in P0; account control per shell design (FND-09), confirm with design                                                                           |
| 7   | Tab counts 124 = 84 resolved + 40 other; 24 + 16 = 40     | §7 "Unread is independent of conversation status"; "define whether All includes resolved"                                                                               | D10: **All ⊇ Resolved**; tabs **overlap**; the arithmetic is illustrative                                                                                    |
| 8   | Badge "24" on Unified Inbox                               | §6 "Unread badge is meaningful; avoid fake counts"                                                                                                                      | Badge = real `counts.unread` for the member; hidden at 0                                                                                                     |
| 9   | Desktop only                                              | §6/§7 mobile: rounded floating bottom nav, lavender background, full-screen profile                                                                                     | Specified in doc 18                                                                                                                                          |
| 10  | Image + paperclip + lightning                             | §7 canned/quick replies, approved WhatsApp templates, product sharing                                                                                                   | Image → image picker; paperclip → file; lightning → quick replies; **Share product** and **Template** actions added to the `+`/attachment menu (design TBD)  |
| 11  | No chat-header actions besides Create Order               | §7 resolve/reopen, mark unread, flag Needs Action, assign, tags, notes, priority, snooze; "primary actions visible; more menu only usable actions"                      | Primary: Create Order, Resolve/Reopen; **More (⋯)**: Mark unread, Flag Needs Action, (P1: Assign, Priority, Snooze). Design TBD                              |
| 12  | Order Draft card looks like part of a sent message        | §8 "Do not send an order confirmation automatically unless configured"                                                                                                  | Card is a **staff-only timeline event** (`conversation_timeline_events`), visually distinct from sent messages; the adjacent text is the actual sent message |
| 13  | Phone/email/address shown for an Instagram customer       | §4 channel identities distinct; match only by reliable identifier/explicit linking                                                                                      | Fields come from the **customers** record (seller-entered/linked); an IG DM provides name/handle/avatar only (D16)                                           |
| 14  | Customer tags VIP/Repeat/Kurta                            | §7 "Keep conversation status and customer tags distinct"                                                                                                                | SellerDesk-native `customer_tags`; conversation labels are a separate (P1) concept                                                                           |
| 15  | Customer notes "Internal Note"                            | §7 customer notes belong to the profile; conversation private notes belong to the thread; make the distinction visible                                                  | Distinct styling/labels in thread vs panel                                                                                                                   |
| 16  | No loading/empty/error/disconnected/expired-window states | §7 lists them as mandatory                                                                                                                                              | See §4 state checklist                                                                                                                                       |
| 17  | Outstanding balance absent                                | §1/§8 customer-level outstanding balance explicitly excluded                                                                                                            | Keep it absent                                                                                                                                               |

## 3. Data bindings (element → source of truth)

| UI element                               | Source                                                                              | Notes                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Workspace name/selector                  | `workspaces`, `workspace_members`                                                   | FND                                                                          |
| Sidebar inbox badge; tab counts          | `GET …/inbox/counts`                                                                | per member; hide badge at 0                                                  |
| Row avatar / name                        | `customer.avatarUrl` / `customer.displayName` (fallback: channel handle → phone)    | initials fallback; no presence                                               |
| Channel glyph                            | `channel.type`                                                                      |                                                                              |
| Preview / time                           | `lastMessage` (media → "Photo", "Document", "Voice message", "Unsupported message") | time in workspace timezone (default `Asia/Kolkata`); "Today/Yesterday/MMM d" |
| Unread badge                             | `unreadCount` (cap 99+)                                                             | `hasUnread` drives bold styling                                              |
| Chat header sub-line                     | `channel.type` + `channel.handle`                                                   |                                                                              |
| **Create Order**                         | route-supplied callback `{conversationId, customerId}`                              | no import of the orders package                                              |
| Bubbles                                  | `timeline` (messages)                                                               | grouping/dates per doc 18                                                    |
| Ticks                                    | `delivery_status` by channel policy (D23)                                           |                                                                              |
| Order Draft card                         | `conversation_timeline_events` (`order_draft_created`) → order summary              | link to order; staff-only                                                    |
| Panel contact rows                       | `customers`                                                                         | hide absent optional fields or show "Not provided"                           |
| Panel stats (orders, total spent, since) | customers summary aggregate (orders: count, `total_spent_minor`, first order date)  | zero-state "No orders yet"; money in integer paise, formatted INR            |
| Tags                                     | `customer_tags`                                                                     | add/remove where authorised                                                  |
| Recent order                             | orders (latest 1–3)                                                                 | number, status, date, amount                                                 |
| Notes                                    | `customer_notes` (author, timestamp)                                                |                                                                              |

## 4. States the mockup does not show but the product requires

Loading skeletons (rows, thread, panel) · empty inbox (no channel connected → connect CTA; connected but no conversations) · no results (search/filter) · no conversation selected (desktop right pane placeholder) · disconnected Instagram/WhatsApp with reconnect · window expired (composer swaps to template picker on WhatsApp; explanation on Instagram) · template picker (approved only; params form) · failed send with retry and preserved draft · offline/network error + retry · permission error (role) · attachment uploading/failed/too large/unsupported · unsupported inbound message placeholder · private-note mode (distinct styling, "not sent to customer") · customer not linked yet ("Add customer details") · panel open/closed (divider handle) · long-text/long-name truncation · very long threads (scroll anchoring, "new messages" affordance).

## 5. Responsive mapping (AGENTS.md §6–§7, §9)

| Width                              | Layout                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop (≥ ~1200 px)               | Collapsible sidebar · list · chat · customer panel (divider handle). The mockup shows this                                                                                                                                           |
| Tablet / narrow web (~768–1199 px) | List + chat; customer panel as an overlay/drawer opened from the header; sidebar collapsed                                                                                                                                           |
| Mobile (< ~768 px, native)         | Rounded **floating bottom nav** (Inbox, Orders, Products, Customers, More) on a lavender background; list → chat as stack navigation; tap the customer header to open a **full-screen profile** (or sheet); no greeting/promo banner |

Breakpoint values live in `@repo/theme` (registered but currently unused). `orientation: 'portrait'` currently locks tablets and must be revisited (doc 06).

## 6. Accessibility notes derived from the mockup

Tabs expose `tablist/tab` semantics with accessible names including counts ("Unread, 24"); unread badges have names ("3 unread messages"); the divider handle is a labelled button ("Collapse customer panel" / "Expand customer panel") with focus ring; list rows are keyboard-navigable; icon-only composer buttons have labels; lavender-on-white and focus colours must meet contrast (the current theme fails: focus `#818CF8` ≈ 2.98:1 on white, input borders ≈ 1.31:1 — FND-08); respect safe areas and keyboard avoidance on native.
