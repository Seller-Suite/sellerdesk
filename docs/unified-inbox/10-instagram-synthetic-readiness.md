# 10 — Instagram synthetic readiness (P0-17)

> Status: synthetic only. No Meta call, credential, connection, message send or gate change. Last updated 2026-12-31.

## 1. What exists

All code is in `apps/api/src/modules/integrations/metaNative/instagram/` and is pure or takes an injected transport.

| Piece                | File                        | Behaviour                                                                                                                                                             |
| -------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect plan         | `instagramConnect.ts`       | Expiry (60 min, checked first), single use, workspace and member match, numeric account id, handle format, reconnect must keep the account id. No token handling.     |
| Channel health       | `instagramConnect.ts`       | Typed transitions: auth error, token expiry or refresh failure → `reauthorization_required`; other events are refused (`null`).                                       |
| Signed receipt → row | `instagramReceiptMapper.ts` | HMAC over the raw bytes (fail closed), parse, route by `entry.id` against the supplied channel rows, same idempotency key shape as WhatsApp. Plans rows; writes none. |
| Reply preparation    | `instagramSendMessage.ts`   | Text only, `graph.instagram.com`, Bearer header only, provider-time window gate before any call, unknown outcomes are never retryable.                                |
| Versioned status     | `instagramReadiness.ts`     | `version: 1`, `mode: 'synthetic'`, `liveEnabled: false` (literal). Capabilities, five approval gates and staged shared work as blockers.                              |

Unverified provider behaviour (read, unsend, media, replays, outbound media, token refresh, profile fetch) stays `disabled` or `not_implemented`. The accepted-send response shape (`message_id`) is unverified until SP-03.

## 2. Approvals that must be recorded before live use

`SP-03` (Instagram OAuth, token, send, media URL evidence), `PP-3` (Meta app review for Instagram), `Q-META-1` (which app secret signs Instagram webhooks), `Q-META-3` (media URL policy), `LIVE_INTAKE_REVIEW` (dead-receipt metrics and real provider readiness checks, `docs/product-roadmap.md` §3). Recording them does not flip `liveEnabled`.

## 3. Staged shared integration (not edited here)

1. Webhook route and verifier (P0-15): `metaNative.verifyAndParseWebhook('instagram', …)` returns `not_ready` and the route returns 503. Wire `verifyAndMapInstagramReceipts` (choose the secret per Q-META-1) and make `persist` use `source` and `channels.type` per request instead of `'whatsapp'`.
2. Drain (P0-15): `webhookDrain.ts` filters receipts to `source = 'whatsapp'`.
3. Outbox sender and messages (shared outbox): `outboxSender.ts` fails any non-WhatsApp channel and `messages.ts` keeps Instagram sends blocked (Q-DB-9). Replace with `instagramSendMessage` plus a transport that uses `redirect: 'error'`, a timeout and the shared per-workspace and per-channel budget.
4. Graph client: `metaGraphClient.ts` targets `graph.facebook.com`; Instagram needs `graph.instagram.com`.
5. Diagnostics and readiness (P0-25): consume `getInstagramAdapterStatus()` rather than re-deriving it.
6. Connect callback, token storage and refresh (META-11, META-14), and the database write that applies `planInstagramChannelConnect`.

`instagramReadiness.test.ts` asserts the shared verifier is still `not_ready` for Instagram. When item 1 lands that test fails on purpose: update the staged list and re-review approvals.
