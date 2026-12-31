# SellerSet rebrand compatibility

SellerSet is the product name seen by people. Many stored and wire identifiers still say
SellerDesk, and they stay that way until a reviewed migration changes them. This page lists what
changed, what is deliberately preserved, and how a future rename must be done.
It does not rename files or packages, change runtime gates, or authorize a deploy.

## What changed

- Visible copy in the app shell, auth, onboarding, orders and customer privacy (#87).
- The default sender display name for auth email is now `SellerSet` (`MAIL_FROM_NAME`).
- Better Auth's display `appName` is `SellerSet`. It is not used in cookie names.
- `SELLERSET_WEB_URL` is the canonical public web URL name. `SELLERDESK_WEB_URL` is still accepted.

## Web URL alias

`parseEnv` resolves the two names before validation:

| Configured                        | Result                                            |
| --------------------------------- | ------------------------------------------------- |
| Neither, or both blank            | Both unset                                        |
| One name only                     | Both names hold that value                        |
| Both, same value (after trimming) | Both names hold that value                        |
| Both, different values            | Startup fails; the error names the variables only |

A blank value counts as unset, so a blank legacy name never conflicts with a set canonical name.
The error never includes either URL, and nothing is logged. Two values that differ only by a
trailing slash count as different on purpose: the safe answer to ambiguity is to stop.
Nothing reads `SELLERDESK_WEB_URL` today; the legacy name is filled so a later reader of either name
sees one value. `turbo.json` lists both names so cache keys follow either.

Rollout: set `SELLERSET_WEB_URL`, deploy, then remove `SELLERDESK_WEB_URL`. Remove the alias in a later
change once no environment uses the legacy name.

## Auth email display name

`MAIL_FROM_NAME` defaults to `SellerSet`. Any explicit value wins, including `SellerDesk` for a
deployment that wants to keep the old sender name. The sender address and sending key are unchanged.
Tests use synthetic addresses and a stubbed network call; no mail is sent.

## Theme storage

The saved light or dark choice stays under the legacy key `sellerdesk.themeMode` on native (SecureStore),
web (`localStorage`), the iOS bootstrap and the web pre-paint script.

The legacy key is authoritative while older builds can still run (cached web bundles, apps awaiting an
update). A build that writes a different key would leave older builds reading a stale choice, and a rolled-back
build would see a split state. So:

- All four read and write paths use the legacy key only.
- A future key, if one is ever added, is never read in preference to the legacy key and is ignored when
  the legacy key is empty, until the migration below is complete.
- Values stay exactly `light` or `dark`.

A later rename should dual-write both keys while still reading the legacy key first, then switch reads
to the new key only after the oldest supported build writes it, then stop writing the legacy key.

## Preserved identifiers

| Identifier                                                                                               | Where                                 | Why it stays                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `sellerdesk` SecureStore prefix                                                                          | `apps/expo/src/lib/authClient.ts`     | Existing signed-in sessions are stored under it                    |
| `sellerdesk-email-otp` plugin id                                                                         | `apps/expo/src/lib/emailOtpClient.ts` | The client and API agree on it                                     |
| `sellerdesk:email-otp` OTP hash context                                                                  | `apps/api/src/modules/auth/otp`       | Changing it invalidates every code issued before the deploy        |
| `x-sellerdesk-client-ip` trusted IP header                                                               | `apps/api/src/modules/auth`           | Proxies are configured to send it                                  |
| `sellerdesk:rate-limit` Redis prefix default                                                             | `apps/api/src/env`                    | A new prefix resets live rate limits                               |
| `application/vnd.sellerdesk.orders.v2+json` media type                                                   | `packages/contracts`                  | A wire contract between client and API                             |
| `@repo/*` packages, file paths, repository, app slug, scheme, bundle and EAS identifiers, database names | Throughout                            | Identity and tooling; changing them is a separate, approved change |
| `sellerdesk.selectedWorkspace.v1` selection key                                                          | `apps/expo/src/shell`                 | Owned by the workspace selection work (W20); not edited here       |

`apps/expo/__tests__/theme/themeStorageCompatibility.test.ts`, `apps/expo/__tests__/lib/sellersetAuthCompatibility.test.ts`
and `apps/api/__tests__/env/sellersetCompatibility.test.ts` pin these so a half-finished rename fails a test.

## Not changed here

- No auth migration, session re-keying or cookie change.
- No domain, DNS, TLS, CORS, OAuth, Meta or email-sending change. `sellerset.app` is not configured.
- No logo or icon change.
- Code comments and docs that still say SellerDesk.
- Strings in areas with active work (Inbox, WhatsApp setup, Settings and Team, readiness) and the
  stored default account name. They are handed to the owners of those areas as a separate patch so
  it applies on top of their current source without conflicts.
