# Workspace list (`GET /api/workspaces`) — security and shared interface

The workspace list is the first read after sign-in: it decides whether the seller lands on setup or in a workspace, and it feeds the workspace switcher. It is private data, so it follows the same rules as the other tenant reads.

## Server

- `apps/api/src/modules/workspaces/list/listWorkspaces.ts` — `listWorkspacesForUser(db, userId)`. One **read-only, repeatable-read** transaction. The first statement re-reads the `users` row, so the account check and the memberships share one snapshot. An id that is not a UUID or an account that no longer exists throws `WorkspaceListActorGoneError`; it never becomes an empty list. Role and permissions come from the member row in that snapshot. Only `id`, `name`, `timezone`, `role` and `permissions` are selected. Removed members and non-`active` workspaces are not listed.
- `apps/api/src/modules/workspaces/list/handler.ts` — `createWorkspaceListHandler(listWorkspaces)`. It runs after `requireAuth` (which already sets `Cache-Control: private, no-store`, including on every refusal). It answers `401 unauthorized` when the account is gone, validates the body against `listWorkspacesResponseSchema` before it leaves, and lets anything else reach the generic 500.

The route is wired to this handler and reader in `routes.ts` and `utils.ts` (the staged adapter patch has been applied and removed).

## Client

- `listWorkspaces` (`@repo/api-client`) accepts only a `200` whose body matches the contract and names each workspace once, and throws instead of returning when its signal was aborted while the body arrived.
- `useWorkspaces({ enabled, userId })` (`apps/expo/src/workspaces/hooks/useWorkspaces.ts`):
  - reads only for a known user, never under the shared `['workspaces', undefined]` key;
  - keeps two counters beside the key. The auth generation rises with the user, the api client or a different defined session id (a missing id while the session loads is not a change). A visit rises with the auth generation and with every readiness change. The key stays `['workspaces', userId]` because W19 writes, cancels and invalidates exactly that key, so the visit is tracked beside it, not in it;
  - starts every visit by clearing the key before anything can read it, and clears it again when the visit ends (user change, retirement, unmount). The list is returned only after that visit has read it or the create flow has published into it, so a list cached by an earlier visit, a disabled stretch, another mount or another client is never shown, not even for one render. A list that lands in the cache while the visit is inactive or refused is cleared at once;
  - checks that its visit is live before it sends anything and again after the answer, so a retired read sends nothing and a retired answer is never cached or shown. The `refetch` it hands out does the same, so a copy kept from a retired visit, or an invalidation while retired, sends nothing. Leaving a key, or unmounting, aborts that read's transport;
  - on a `401` or `403` it **latches** for the auth generation, even when the answer arrives after readiness changed: the cached list is removed, `data` is `undefined`, `isError` is true and nothing refetches, through any transient readiness change, until a `refetch()` answers with a successful list for the same visit and auth generation with no newer denial meanwhile (a 500, network error, abort or stale answer leaves it latched), or a different sign-in begins. A user snapshot that is missing only while the session is unsettled is a gap, not a sign-out: the confirmed user persists through it (no data is offered meanwhile), so the same user coming back keeps the auth generation and its refusal, while a settled sign-out or a different user starts a new one. A refusal for another user, session or client is dropped with its visit;
  - any other failure keeps the last list, so a network blip does not drop a seller out of their workspace.

## Composition with the workspace selection (W20)

The root (`apps/expo/src/app/_layout.tsx`) gives `WorkspaceSelectionHostProvider` three things, and both the list and the selection read them from it:

- `sessionId` — `resolveCoherentSessionId(session.data)`: named only when the session record belongs to the signed-in user (`data.session.userId === data.user.id`) and its id is not blank. Replacing it retires the sign-in generation. The binding keeps its identity while the same session is merely re-fetched.
- `client` — the one api client. Replacing it retires the generation too.
- `isSettled` — `isSessionSettled(session)`: false while the session is loading, refreshing or failed. It is carried on its own channel, so it retires readiness without resetting the generation or reloading storage.

While the host is unsettled, or names no session:

- `useWorkspaces` does not read, aborts its read in flight, drops the cached list under `['workspaces', userId]` and returns no data;
- the selection is not ready, exposes no business, refuses `selectWorkspace`, and clears no other business's cache;
- `WorkspaceStack` keeps the routes where the last settled answer for that user put them, so setup and workspace screens are not unmounted and a create in flight is not aborted. It lays no loader over them (the shell's own cover and the feature hosts' session gating hold the workspace screens); a Retry cover that re-reads the session appears only when the session itself failed. Before any settled answer exists for the user, the first-load cover applies as before.

When it settles again with the same session, the list is read afresh and the selection resumes from the saved id without a second storage read. A new session or user starts a new generation as before. The saved id stays under the legacy key `sellerdesk.selectedWorkspace.v1.<encoded user id>`; nothing here writes or clears it.

Note: better-auth refetches the session on window focus by default, so a focus can briefly retire readiness; no screen is unmounted, but this was not observed on a device or in a browser.

A late 401 or 403 from a read of the same sign-in (user, session and client) latches the list as refused even when a newer read has already succeeded: the cached list goes, the selection exposes nothing, every business's scoped queries are cleared, and Retry reads again.

## Interface other workstreams rely on (unchanged)

| Consumer                                                      | Relies on                                                                                                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W19 create (`useCreateWorkspace`)                             | Query key `[...WORKSPACES_QUERY_KEY, userId]` and data `WorkspaceListItem[]` for `cancelQueries`, `setQueryData` and `invalidateQueries({ exact: true })`. `listWorkspaces(userId) => Promise<WorkspaceListItem[]>` dependency. |
| W20 selection (`WorkspaceProvider`, `WorkspaceStack`)         | The hook result's `data`, `isPending`, `isError` and `refetch`. `data` is `undefined` while pending, refused or inactive, so `workspaces.data ?? NO_WORKSPACES` still yields an empty list and the stack shows its retry cover. |
| Every `invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY })` | The `['workspaces']` prefix.                                                                                                                                                                                                    |

W19 and W20 must not add fields to the key or read the list under any other key.
