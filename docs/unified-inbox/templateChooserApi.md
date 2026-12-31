# Approved template chooser: read and preview

Scope of roadmap item P1-04 (templates part) and `05` API-07 (`GET templates`). Read, search, preview
and an explicit selection handoff only. Nothing here syncs templates from Meta, sends a message,
collects template parameters or touches provider credentials.

## Endpoint

`GET /api/workspaces/:workspaceId/inbox/channels/:channelId/templates`

| Query      | Rule                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`     | Optional exact template name (1 to 512 characters); the chooser uses it with `language` to re-read one template just before a handoff.                                         |
| `language` | Optional exact match on the stored language code (1 to 32 characters).                                                                                                         |
| `q`        | Optional contains search, trimmed, 1 to 100 characters, case-insensitive. Matches the template name and the text of its header, body and footer. `%`, `_` and `\` are literal. |
| `limit`    | Optional, 1 to 100, default 50.                                                                                                                                                |
| `cursor`   | Optional opaque token from the previous page; keyset order is name, then language.                                                                                             |

Unknown query keys and malformed values return 422 `validation_failed`.

- Caching: every reply of this path, refusals and unexpected failures included, carries
  `Cache-Control: private, no-store`. A router-level middleware registered before the authentication guard
  sets it and re-applies it after the handler, so it does not depend on any single guard. The client's
  `cache: no-store` is not relied on.
- Authorization: signed-in session, active membership of `:workspaceId`, permission `inbox.read`.
  Guards run before query validation, so a non-member always sees 404 `workspace_not_found`.
  The read then runs in one repeatable-read, read-only snapshot whose first statement re-checks the actor:
  the member row must match `(workspace, memberId, session user)`, not be removed, belong to an active
  workspace, and hold a current role that grants `inbox.read`. The route's earlier membership claim is never
  trusted for the data read. A failed re-check returns 404 `workspace_not_found` (no member, removed member,
  other user's member id, inactive workspace) or 403 `forbidden` (role without `inbox.read`) and no data.
  There is no row lock because Postgres refuses locks in a read-only transaction; the snapshot is the guarantee.
- Tenancy: the channel is looked up by `(workspace_id, channel_id)` and templates are read by the same
  pair, which the `whatsapp_templates` composite foreign key also enforces. A missing channel, a channel of
  another workspace, a non-UUID id and an Instagram channel all return 404 `channel_not_found`.
- Only rows with status `APPROVED` are returned. No other status can be requested.
- Disconnected channels still list their templates; `channel.status` tells the client the truth so it can
  explain why a template cannot be used. The send path stays the authority and still refuses with
  `channel_disconnected`.

## Response

`TemplateChooserResponse` in `@repo/contracts` (`packages/contracts/src/inbox/templateChooser.ts`):
`channel {id, type, status}`, `items`, `cursor`, `languages` and `lastSyncedAt`.

- `languages` lists every language that has an approved template on the channel, whatever the filters, so
  the chooser can tell "no templates" from "no match" and keep its language choices while a search loads.
- `lastSyncedAt` is the newest `last_synced_at` of any template row of the channel, or `null`.
- An item carries `id`, `name`, `language`, `revision` (the row's `updated_at`), `category`, `headerText`, `bodyText`, `footerText`, button
  `{type, text}` pairs (never targets), `parameterCount`, `sendable` and `unsupportedReason`.
  Meta template ids, workspace and channel ids, raw components and button URLs are never returned.
- `sendable` and `unsupportedReason` come from the existing send gate (`validTemplateParams`), so the chooser
  cannot disagree with what `POST …/messages` would accept. Today a media header (`unsupported_header`) or
  unreadable components (`unsupported_content`) make a template not sendable. The preview text keeps
  `{{n}}` placeholders; nothing is substituted.

## Client and chooser

- `listApprovedTemplates` in `@repo/api-client` parses the query before any request, sends `cache: no-store`,
  forwards the abort signal, and refuses a reply whose `channel.id` is not the one requested.
- `TemplateChooser` in `apps/expo/src/inbox/templateChooser/` is a `Modal` (dialog on wide screens, full
  screen on narrow ones). It takes no user or workspace props. It reads the real `authClient.useSession()`
  and the selected workspace and its permissions, and follows the Orders visit pattern (commit `38b4edc`):
  - A visit is keyed by user, session id, transport revision, workspace, sorted permissions, channel and the
    opening `target` `{consumerId, conversationId, openingId}` (all three must be non-blank, or nothing is
    requested).
    Any change retires the visit: the pick, draft search, language choices, in-flight check and cached
    queries are dropped, and a retained handler from the old visit does nothing.
  - While the session or workspace selection is pending, refreshing or in error, or the permission
    `inbox.read` is missing, nothing is requested or shown.
  - A real 401, 403 or 404 (from the list, a retired filter or the pre-handoff check) latches a refusal for
    the visit: no template data is shown, nothing is retried, the cache is removed, and the latch survives a
    session refresh for the same identity but not a new session.
  - Every dispatch is checked against the live visit generation, which changes on unmount, loss of readiness
    and a latched refusal: the query function checks before dispatching and again before accepting a reply,
    retries stop, and the refetch and next-page functions the chooser hands out do nothing once the visit is
    retired. A refusal from an earlier generation is ignored.
    Each mounted list reader also registers the generation it was mounted under and unregisters on unmount, so
    the query functions of a reader that was retired by a loss of readiness stay dead even when the same visit
    (same user, session, workspace, channel and opening) becomes ready again; only the new reader may read.
  - The preview is always rendered from the live list entry. A failed refetch, a de-approved template or an
    error drops the pick (and the language choices); a changed `revision` is shown with a notice.
- Handoff: "Use this template" first re-reads `name` + `language` from the server and calls `onSelect` only if
  the same template id is still present, `APPROVED`, with the same `revision`, `sendable`, on a `connected`
  channel, for a visit and pick that are still current. `onSelect` receives only
  `{ channelId, name, language }` and the `target`. Nothing is sent; the chooser does not close itself.
  The callback is registered per render of the live visit: only the latest callback of the current opening can
  be reached, and one from an earlier render, opening, conversation or consumer on the same channel is not.
- Instagram conversations show an explanation and make no request. A closed or closing reply window only
  changes the explanatory banner; the server window state comes from the conversation detail.

## Not done here

Template sync from Meta, parameter entry, sending, quick replies, and wiring the chooser into the inbox
composer. The composer owner passes the conversation's channel, a `target` with a fresh `openingId` for each opening, and `window.state`, and handles `onSelect`.
