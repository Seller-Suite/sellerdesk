# Receipt crash and recovery acceptance (W53)

This is a test-only extension of the existing webhook and receipt-health tests, not a new
worker, provider or retry policy. The current drain claims only WhatsApp receipts. Instagram
processing remains held. No real provider request, customer message or credential is used.

- `apps/api/__tests__/modules/inbox/loops/webhookCrashRecovery.test.ts` records the actual claim
  and fenced update predicates with the existing database-free recording fake. It checks
  source/channel/event scope, crash-exhaustion before projection, and controlled receive-only
  shutdown while an empty claim is still in flight. The fake cannot establish PostgreSQL
  concurrency or isolation.
- `apps/api/__tests__/db/webhookCrashRecovery.test.ts` uses the existing disposable PostgreSQL
  harness, not a production or shared database. It exercises the signed synthetic route, same
  provider reference across workspace/channel, duplicate echo, source mismatch, excluded
  Instagram claim, unresolved identity held through bounded retries, and a status claim
  superseded after claim commit but before apply begins. It counts abandoned claims to exhaust
  the real retry budget, then validates the scoped, redacted receipt health projection. Tests
  advance only fixture-row timestamps; they do not assert wall-clock delays or simulate provider
  delivery. The controlled transaction seam makes the lease transition deterministic, not a real
  operating-system crash. Existing real-PG webhook/receipt-health suites cover the complementary
  transactional inbound fencing, early status correlation, multipart atomicity and redaction.

Run with the repository's pinned tools:

```sh
pnpm --filter @repo/api test -- __tests__/modules/inbox/loops
pnpm --filter @repo/api test:db -- __tests__/db/webhookCrashRecovery.test.ts
```

The database command is for the repository's existing loopback disposable test-database
configuration or CI only. Do not point it to a shared or production database. The readiness
reader still reports Meta unverified; neither this acceptance nor a green fixture run authorizes
activation, real sends or a new retention policy.
