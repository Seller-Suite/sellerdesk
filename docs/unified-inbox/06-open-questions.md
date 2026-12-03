# 06 — Open questions

> Answer in any form ("Q-33: Priya owns it"). Every question has a **default** that the plan uses until you answer, so nothing is blocked unless marked **BLOCKS**. Detailed per-area questions with their own IDs (Q-DB-n, Q-META-n, Q-FE-n) live at the end of `02`, `03` and `04`; the ones that need a human decision are consolidated here.

## A. Answered (recorded in the plan)

| ID | Your answer | Where it landed |
|---|---|---|
| **Q-1** | Yes: a seller reply that reaches `sent` reopens a resolved conversation. | `01` DEC-4, `02` DB-8, tasks `PRJ-04/05` |
| **Q-3** | Not Supabase. Storage is Cloudflare R2, but never tied to it: any S3-compatible bucket, configured by environment variables that you will add later. The pattern comes from the Ebat repo (`Ebat_dev-main/src/actions/fileUpload.ts`). | `01` DEC-9 and §5.7 (`STORAGE_*` names), `02` DB-2/DB-3, `03` §H, task `API-08`; Supabase Realtime and the `realtime.messages` policy are removed, so Phase 2 push is an API SSE stream |
| **Q-5** | Plan all the tables: self-serve workspace creation, invitations, member management. | `02` §1.1 (`workspace_invitations`, "Workspace lifecycle"), `01` §5.2, tasks `FND-05`, `FND-07`, `FND-17`, `FND-18` |
| **Q-7** | Yes, update AGENTS.md. | Task `T-001` (you still see the diff before it is merged) |
| **Q-8** | You have developer permissions on the Meta app only. | Task `T-004`: P0 is built and tested in development mode (app roles and test recipients). Business Verification, App Review and Embedded Signup are not started; they gate real customers, not development |

Answers received in the second round:

| ID | Your answer | Effect on the plan |
|---|---|---|
| **Q-2** | No staging or dev API with a public HTTPS URL for now. | Rule 11 in `05`: Meta-facing code is built against payload fixtures and Graph mocks; SP-01, SP-03, SP-04 and every live Meta check are deferred. SP-02 (outbound calls) can still run. I will not suggest tunnelling tools; give me a URL when you have one |
| **Q-30** | Postgres is on Supabase for now. | `02` DB-2: Supabase is the Postgres host only (pooler, `prepare:false`, no session-level features). Storage stays R2/S3; push stays SSE |
| **Q-31** | Decide the bucket privacy and CORS at implementation time; I should ask then. | Task `API-08` starts with a question to you before touching the bucket |
| **Q-32** | You will add the `workspaceInvitation` template later; not a blocker. | `FND-17` codes the call and the template name; the invitation email is skipped in tests via the existing mail mock; 7-day expiry stays the default |
| **Q-33** | You will take care of Business Verification, App Review and Embedded Signup. | `T-004` owner = you. Go-live is gated on your progress, development mode is not |
| **Q-34** | No unlimited workspaces: plans (Base, Pro, …) will differ in number of workspaces, connectable providers, products, orders and more. | New `07-plans-and-entitlements.md`, decision `DEC-12`, tasks `ENT-01…06`, error codes `plan_limit_reached` / `feature_not_in_plan` |

Answers received in the third round:

| ID | Your answer | Effect on the plan |
|---|---|---|
| **Q-35** | Plan numbers must be configurable, built as config. | `07` §4a: one typed `plans.config.ts` is the only catalogue source; a sync script writes new immutable versions when values change. Real numbers are edited in that file, not in code. Placeholders only until you provide them |
| **Q-36** | Order limit period must be configurable (monthly, yearly, lifetime, …). | `07` EN-12 and §3: each plan's `orders.max` has `period` (`day`, `week`, `month`, `year`, `lifetime`) and `anchor` (calendar or subscription) |
| **Q-37** | When a subscription ends, fall back to the free plan; there will be a free plan. | `07` EN-9: fall back to the configured free default plan; nothing is deleted |
| **Q-38** | Free versus trial must be easily configurable. | `07` EN-13 and §4a: `trialDays` per plan; `signup.initialPlan` and optional `signup.trialPlan` switches; trial end falls back to free automatically |
| **Q-39** | No payment question: a user can give a teammate a role such as moderator, like GitHub. | New `08` §1: roles `owner`, `admin`, `moderator`, `agent`; routes check permissions from one table; assignment rules; billing stays with the creator's account |
| **Q-40** | Upgrade path will be discussed later. | `ENT-05` ships a plain "plan and usage" screen only; no upgrade UI is built |
| **Q-41** | Reversed: remove the support access to a user's inbox and avoid the complexity; if needed, do a video call. | No support-session feature. Platform admins manage plans only and cannot read workspace content (`01` DEC-13, `02` Q-DB-20). Tasks `SUP-*` removed |

## A2. Still open (none blocks the first tasks)

| ID | Question | Why it matters | Default if you say nothing | Blocks |
|---|---|---|---|---|
| **Q-35b** | **Plan numbers.** When you are ready, fill the real values into `plans.config.ts` (Base, Pro, others): workspaces, members, channels, WhatsApp/Instagram, quick replies, products, orders with their period. | They are configuration, so nothing waits on them. | Placeholder values in `07` §4a. | Pilot, pricing page |
| **Q-43** | **Moderator permissions:** is the default in `08` §1.1 right (agent + manage quick replies, see members; cannot connect channels, manage members or erase customers)? Can an admin make another admin, or only an owner? Should ownership be shareable (several owners) as assumed? | One table in `@repo/contracts`. | As in `08` §1.1 and §1.2. | `FND-19` |

## B. Product decisions (defaults are safe; confirm before the related UI/task)

| ID | Question | Default |
|---|---|---|
| **Q-9** | **Instagram outbound attachments in P0?** Instagram fetches media from a public URL; our files are in a private bucket with short-lived signed URLs. Unless the spike proves Meta can fetch those in time, we would need public URLs (a security trade-off you must approve). | Instagram sends **text only** in P0; attachments disabled until SP-03 shows a safe way. (WhatsApp sends media by uploading to Meta, so it is unaffected.) |
| **Q-10** | Does a **template message** count as answering the customer (clears Needs Action)? | Yes. |
| **Q-11** | **Snooze and Pending** statuses: in P0 or later? | Schema supports them; no UI/actions in P0. |
| **Q-15** | If a send times out (outcome unknown), may the seller **resend**? It can create a duplicate customer message; Meta may not give us a way to check. | Show "Not confirmed" with an explicit "Send again" and a duplicate warning; never automatic. |
| **Q-16** | **Emoji button** in the composer in P0? (AGENTS §7 lists it.) | Use the phone/OS keyboard emoji only; no picker (needs your sign-off because it differs from the mockup). |
| **Q-17** | Should the composer **clear when Send is tapped** (and restore the text if the request is rejected before being queued), or only after acceptance? | Clear on tap. |
| **Q-18** | Mobile bottom navigation will show only built modules (initially just Inbox). Keep the **iPad portrait lock**? Tablet: sidebar behind a toggle? | Built modules only; keep the lock; sidebar behind a toggle. |
| **Q-19** | **Design tokens:** who signs off the lavender/purple palette, focus ring, and pane widths (list 390, panel 330)? (Today's focus and input-border colours fail contrast.) | Designer provides values; I will implement names and contrast tests, not guess hex values from the mockup. |
| **Q-23** | **Orders:** does an orders module exist or is it planned soon? The mockup's "Create Order", stats (orders, total spent, customer since) and recent order depend on it. | Hide Create Order until its route exists; panel stats show "No orders yet" via an interface that returns empty until orders ships. |
| **Q-24** | **Language:** English only for P0? i18n later? | English only; strings in a typed constants module. |
| **Q-25** | **Visibility:** can every member see every conversation (no assignment in P0)? (Role permissions are now in `08` §1; see Q-43.) | All members see all; channel connect needs `channels.manage`; quick-reply writes need `quickReplies.manage`. |
| **Q-20** | Is it acceptable that **live push updates come after launch** (P0 refreshes on focus and every ~20 s)? | Yes; push is a Phase-2 task (REL-04) once the transport is chosen. |
| **Q-21** | Customer **email uniqueness**, **user account deletion** while they belong to a workspace, **workspace deletion**. | Email not unique (phone is, per workspace); account deletion blocked until active memberships are removed, then retained membership rows are detached (02 Q-DB-15); workspace deletion = mark deleting, delete children in order, keep audit rows. |
| **Q-22** | Workspace **timezone**: ask at creation, or default? | Default `Asia/Kolkata`, editable later. |
| **Q-28** | Is **web E2E** part of the P0 gate or only native Maestro flows? | Maestro only. |

## C. Engineering and risk decisions

| ID | Question | Default |
|---|---|---|
| **Q-4** | Run the background loops (webhook drain, sender, copier, health, token refresh) **inside the API process** or as a **separate worker app**? How many API replicas? | In-process behind `INBOX_LOOPS_ENABLED`; designed (leases, `SKIP LOCKED`) to move to `apps/worker` and to run on several replicas. |
| **Q-6** | Does Instagram need its **own Meta app/secret** (vs the same one as WhatsApp)? | Same app secret; the webhook-capture spike (SP-01) answers it. |
| **Q-12** | **Licence:** we plan to use Chatwoot only as a behavioural reference and write our own code. If any Chatwoot file is translated, MIT notices are required (and never `enterprise/`). Is "reference only" acceptable, with counsel consulted only if code is adapted? | Reference only; no code adapted. |
| **Q-13** | **Retention** (product/legal): processed webhook receipts 30 days, failed/dead 90; outbox sent 30 / abandoned 90; messages kept until deletion/erasure; attachments follow messages; unconsumed uploads 24 h; audit 12 months; logs 30 days. | As listed (proposal). |
| **Q-14** | **Malware scanning** of inbound attachments before storing/sharing? | No scanner in P0; downloads are forced as attachments; inline preview/share blocked until a scanner is approved. |
| **Q-26** | **Expected volume:** workspaces, conversations per workspace, messages per day, peak per minute (also affects Graph budgets and the per-conversation lock). | Pilot-scale (tens of workspaces); performance verified at 50k conversations per workspace (REL-03). |
| **Q-27** | **Compliance / data residency:** any constraint on storing WhatsApp/Instagram content or customer phone numbers (location of database/storage, DPA, India DPDP)? | Unknown; erasure and retention features are built in, hosting region is your call. |
| **Q-29** | The existing **auth rate limiter fails open** when Redis is down (documented in the README). Accept that risk (with an owner and follow-up) or change it? Provider (Graph) budgets will fail **closed** regardless. | Record as accepted risk with an owner in REL-02; no change in this project. |

## D. Facts only Meta can answer (no action from you; the spikes close them)

Whether Instagram uses the same app secret; webhook retry behaviour and batching; the exact window rules (WhatsApp 24h and Instagram exceptions); whether Meta can fetch short-lived signed media URLs; whether any send idempotency key or status-callback echo exists; token lifetimes and refresh endpoints; Embedded Signup details on iOS/Android; template status set and media limits; Instagram read-receipt meaning; Business Verification and App Review lead times. Full list with the spike that closes each: `03` §G (SP-01…SP-04). Until closed, these are marked **[verify]** in `02` and `03` and the plan takes the safe default.

## E. Defaults I will proceed with unless you object (technical, low risk)

- One conversation per contact per channel; customer message reopens (decided).
- Better Auth session for the inbox (same guard as the admin route: no cookie cache, no refresh, verified email).
- Provider ids stored as `text`; local `seq` ordering; lock-before-`nextval` rule.
- Search: 3–100 characters, accent-insensitive, name/handle/phone/customer name/last-message preview only.
- Unread/Needs Action/window semantics exactly as in `02` §2.
- Keyset pagination only; opaque cursors; no offset.
- Webhook signatures verified on raw bytes, fail-closed; no timestamp replay window (Meta has none), idempotency keys instead.
- No new frontend dependencies beyond those listed in `04` §8.4, each checked for maintenance/security before adding.
