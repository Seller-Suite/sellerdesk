# MVP operation recovery: staged admission and release checklist

Decision: original device/browser only, approved 2027-01-02. This is an engineering
scope decision, not authorization to turn on a production write or provider gate.

## Guarantee and limits

The client may persist only the protected operation ID and fingerprint in its
existing native SecureStore or encrypted browser-origin storage. Do not persist
request bodies, customer or commerce data, session material, member identity or
a second operation identifier. Keep an uncertain attempt blocked until an
authoritative terminal response for the exact pair and original currently
authorized actor is obtained. A missing/corrupt pair in an identified pending
attempt, inaccessible key, actor mismatch, network error, unknown receipt or
absent route is not a definitive non-commit. Never silently clear or retry it,
generate a replacement pair for that unresolved intent, replay the legacy
writer, or transfer recovery to another member. Manual investigation means
human review of existing authorized business records; it is not an admin
override, receipt disclosure, deletion, repair or automatic business mutation.

The guarantee is limited to the original supported storage installation/origin
and original actor. A complete browser storage wipe or app reinstall can make
an earlier slot indistinguishable from first use; this does not prove the earlier
intent did not commit. If loss is known, safely stop that intent and seek manual
investigation. Do not promise detection of all storage destruction, cross-device
or team duplicate-intent prevention, native cross-process CAS, or a universal
cross-tab guarantee apart from the validated backend behavior. Loss of access
through membership removal or workspace suspension must not permit another actor
to resolve the receipt.

The database receipt key is workspace/operation ID; exact reads additionally
bind member, actor hash and fingerprint. The partial unique index covers only
pending workspace/member/actor/kind, not a durable intent identity across
devices or new keys after a terminal commit. Migration 0025 has no retention
timestamp or automatic TTL and references the workspace and member without
delete cascade. Retention, lawful erasure and removed-member support require
explicit policy before release. Do not invent expiry, garbage collection or
administrative recovery.

## Current verified call graph

Baseline: main `fcf2a0dfc27ff5fd60b06a96e9720dcc18d85266` (2027-01-02).
All five internal registered writers exist; #256 is synthetic acceptance, not
activation. App startup currently supplies the old mode implicitly.

| Existing entrypoint                                                   | Startup adapter and required aware configuration                                      | Receipt kind        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------- |
| `modules/orders/routes.ts` create POST (manual and chat-linked input) | `createManualOrder(db, request, { recovery: 'recovery-aware' })`                      | manual_order_create |
| `modules/products/routes.ts` create POST                              | `createProduct(db, request, catalogWritePolicy, { legacyKeyMode: 'recovery-aware' })` | product_create      |
| `modules/products/routes.ts` variant stock-adjustment POST            | `adjustStock(db, request, catalogWritePolicy, { legacyKeyMode: 'recovery-aware' })`   | stock_adjustment    |
| `modules/orderPayments/routes.ts` payment POST                        | `recordLedgerEntry(db, request, { enabled: false, legacyKeyMode: 'recovery-aware' })` | payment_record      |
| Same ledger router, refund POST                                       | Same ledger adapter and aware configuration                                           | refund_record       |

Current `apps/api/src/index.ts` lines 231, 261–262 and 270 supply the four
adapters without those options. Existing route checks and write gates remain
separate; they must not derive authority from recovery configuration. Strict
current session, workspace, member, role and business permissions still apply.
Chat-linked creation uses the same manual writer and is not a sixth receipt kind.

At this baseline the only source insertion sites for the four underlying legacy
receipt tables are `modules/orders/createOrder.ts`, `modules/productManagement/createProduct.ts`,
`modules/productManagement/adjustStock.ts` and `modules/orderPayments/recordLedgerEntry.ts`.
No separate background-worker entrypoint to these writers was found in the
audited API/package source. Re-audit actual deployed binaries, jobs, migrations
and future entrypoints before any rollout; this source inventory does not prove
a live deployment is free of older versions.

`apps/api/src/modules/operationRecovery/admission.ts` uses a domain-separated
two-integer PostgreSQL transaction advisory lock on workspace and canonical
operation UUID, shared across all five kinds, followed by current actor checks
before registry disclosure and the existing domain locking/replay/write path.
Aware legacy mode refuses registered keys even for another kind/member or once
terminal. Legacy UUID spelling normalization is admission-only; preserve
historical hash and exact replay behavior for nonregistered keys.
`service.ts` independently recomputes the canonical request fingerprint,
refuses terminal replay or adoption of existing legacy receipts, and verifies
the durable business row before committing the receipt in the same transaction.

At the audited baseline the recovery router was unmounted and default disabled,
with a single `enabled` setting. This staged composition adds an independent
prepare setting and default-deny kind gate and uses exact-path middleware to avoid blocking
its sibling dispatch route. Existing status and fence remain separate from the
business activation gates and still require current receipt authority. App startup
is unchanged. All source tests/merge results are engineering evidence, not proof
of deployed state.

## Release sequence (all steps remain staged until expressly authorized)

1. Complete independently reviewed synthetic transport and actual staged device
   host integration. Use exact body-only original token; no query, URL,
   logging, stored payload or generic result replay. Dedicated registered
   dispatch must use actual writer transactions only, strict current actor
   authorization and intended kind/path/payload; no legacy fallback. Even a
   successful response cannot clear the protected slot without exact terminal
   receipt proof. Nonterminal or malformed responses remain blocked.
2. Add trusted, independently controlled server rollout states: all legacy
   writers aware; new prepare and registered dispatch admitting; existing
   status/fence resolving. These are proposed capabilities, not names of
   implemented flags. Reject impossible states; no per-module partial opt-in.
   Recovery remains unavailable until the whole writer population is aware.
3. In a separately authorized disposable/staging environment, apply the reviewed
   migration and deploy aware legacy admission everywhere while all new recovery
   routes/host gates remain off. Drain old binaries, in-flight work, queued
   jobs and stale deployment replicas; verify actual runtime configuration for
   every write path, not merely source or latest image. Preserve legacy
   compatibility including unregistered UUID retries. Do not allow an old
   unaware writer to overlap any enabled prepare, fence or registered dispatch:
   such a writer can race after a fence and commit outside the receipt lock.
4. Verify actual route/SDK/host integration in synthetic fixtures: all five
   canonical kinds, shared-lock contention and fences, delayed legacy requests,
   malformed/current-versus-retired actor and target, same-scope credential
   delay, same-device restart/corruption, safe unknown status, duplicate
   dispatch refusal, cross-kind and cross-member keys, historical replay
   compatibility, capability disabled and rollback transitions. No physical
   device, deployment or live provider proof follows from synthetic tests.
5. Only after staging proof, retention/erasure and support policy resolution,
   explicit authorization and operational review, consider production rollout.
   Maintain independent actual write feature gates. This document does not
   authorize live writes, production deployment, provider activation or spend.

## Rollback invariant

Stop admission of **new prepares and registered dispatch** before disabling
clients. Preserve original status and exact fence access for still-authorized
actors with unresolved attempts, and retain aware legacy admission across all
writers. Keep schema and receipts intact; never return to unaware binaries
while registered keys or unresolved attempts may exist. Do not delete or
rewrite receipts, classify absence as not committed, or replay the old POST.
A UI or service outage must not create authority to resubmit. The staged router can split prepare admission from resolution; the separate
registered dispatch gate must use the same trusted composition. Actual startup
configuration and fleet conformance remain release blockers, not a reason to
disable all recovery access.

The final activation/rollback proof must include ordinary mounted old
entrypoints, not only direct registered writer acceptance (#256). At minimum,
a synthetic deployment-composition test should assert every actual route uses
the shared aware wrapper, old-mode defaults remain unchanged while recovery is
off, partial/mixed rollout is rejected, ordinary unregistered keys still
replay exactly, and disabled prepare/dispatch leaves exact authorized status
and fence reachable. A separate deployment conformance/drain check remains
necessary; an integration test cannot prove every replica is updated.
