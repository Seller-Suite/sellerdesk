# Draft-only AI seller copilot: review flow (P0-22)

Status: built and tested locally. Not merged. Not mounted in any screen. No provider is configured.

## What exists

| Layer     | Path                                         | Role                                                                                                                  |
| --------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Contracts | `packages/contracts/src/aiCopilot/`          | Public response schema (strict, `draftOnly: true`, draft orders `executable: false`), bounds, required permissions    |
| API       | `apps/api/src/modules/aiAgent/routes.ts`     | `POST /api/workspaces/:workspaceId/ai-copilot/conversations/:conversationId/proposals`, calls `proposeAgentAction`    |
| API       | `apps/api/src/modules/aiAgent/repository.ts` | DB-backed conversation access, history reader (no private, deleted, failed or non-text messages) and catalog resolver |
| Client    | `packages/api-client/src/aiCopilot.ts`       | `requestAiProposal`: typed request, response validation, refuses an answer for another conversation                   |
| UI        | `apps/expo/src/aiCopilot/`                   | `AiCopilotPanel`: ask, preview, edit, copy, reject. No send, order, payment or stock control                          |

## Request rules

- Session, workspace membership and permissions come from the server. The path ids are the only input; there is no body.
- Required permissions: `inbox.read`, `inbox.reply` and `products.read` (every role has them today; denial is enforced by the route, not by the matrix).
- A conversation outside the workspace answers 404, the same as a missing one, and the provider is never called.
- The caller is authorized again from a fresh `getSessionUser` read, not the identity captured at the start. This happens after the history is read and before the provider, after the provider and before any catalog read, and once more at the end. Each check needs the same user id, the same member id, the exact original permission set and conversation access.
- A revoked session or a different actor answers 401, a removed or different member 404, any permission change 403 (even to a superset) and a lost conversation 404. Nothing from the draft is returned in any of them.
- `SessionUser` carries no session id, so the server compares the user id only. A different session of the same user passes. Binding a request to a session id is future work: it needs `SessionUser` (or the auth middleware) to expose the session id, and then `revalidate` should require the id captured at the start. The client already binds its visit to the session id.
- With no provider configured (`agent: null` in the composition root) the route answers 503 and reads nothing.
- Provider failures, timeouts, malformed output and unfillable draft orders become a handoff with fixed text. Provider error text is never returned.
- Prices and stock come from the catalog resolver, never from the model.

## Review rules in the UI

- `AiCopilotPanel` takes only `conversationId`. The user, session id, session owner, API client, workspace, permissions and readiness come from live state, and the session must belong to the user it is shown with. Readiness means the session is not pending, not refetching and not errored, workspace selection is settled and the identity is coherent.
- The panel remounts when any of those changes. A request, an accepted answer and a copy each check that the visit is current and that its scope is still the live one, read when they run. A retained press handler cannot dispatch a request or write to the clipboard after the visit is retired, while readiness is lost, or after a refusal.
- A live generation counter retires everything built for an earlier draft or attempt, which the visit check alone cannot do inside one visit. It moves on every new request, reject, dismiss, cancel, refusal and loss of readiness (including a refetch). Each callback captures the generation of the render that built it and reads the live one when it runs, so an old Copy, Ask, Reject or Cancel is a no-op after same-identity recovery, after a discard and after a new draft. The request hook is tagged with the attempt number: it neither dispatches nor accepts an answer for an attempt that is no longer the newest, or that was aborted. The generation is a number; no draft text is held in it.
- A 401, 403 or 404 refusal latches the visit into a denial (the same latch as the private-read visit on main) and refreshes workspace capabilities. The denial clears only when the scope changes.
- Losing readiness drops the draft and aborts the request. Cancel aborts the request, shows a canceled state and drops a late answer.
- Nothing is requested until the seller presses "Draft with assistant".
- A reply is editable and can be copied. The seller pastes it into the composer; nothing is sent from here.
- A draft order is a preview with a copyable summary. It is not an order, holds no stock and records no payment.
- Reject discards the draft locally.
- A draft older than five minutes is flagged as possibly out of date.
- `apps/expo/src/aiCopilot/usePrivateReadVisit.ts` mirrors the hook on main (#82). Replace it with the shared import after the branch is rebased.

## Shared integration (staged for the central lock)

These shared files carry the only edits outside AI-specific paths. The AI code needs all of them to build and test, so they must land together with it. Each is a small additive edit for the central lock holder to review:

1. `packages/contracts/src/index.ts`: export `./aiCopilot/constants` and `./aiCopilot/proposal`.
2. `packages/api-client/src/index.ts`: export `requestAiProposal` and `AiProposalScopeError`.
3. `apps/api/src/types.ts`, `apps/api/src/app.ts`: optional `aiAgentRoutes` dependency, mounted at `/`.
4. `apps/api/src/index.ts`: builds `createAiAgentRoutes` with `agent: null` and the DB-backed conversation access.

Still to do by whoever owns the integration:

- Mount `AiCopilotPanel` in the inbox conversation view. The inbox UI was out of scope here.
- Wire a real, approved provider and the DB-backed `createAgentHistoryReader` and `createAgentCatalogResolver` into `agent` in `apps/api/src/index.ts`. Until then the endpoint answers 503.
- Add a per-member rate limit before a hosted provider is connected.

## Known gaps

- Rejecting or copying a draft is not recorded on the server. The roadmap's audit requirement (every agent reply, tool call and result recorded) is not met by this change.
- Automatic customer replies and order creation from a customer-confirmed payload are not part of this flow.
- Automated provider evaluation uses only synthetic fixtures. No model was called.
