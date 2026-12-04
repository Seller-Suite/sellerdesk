# Expo Turbo Starter

> The boring monorepo wiring is done. Build the interesting part.

Most Expo ideas start with the same few hours of work: set up the workspace, make Metro happy,
wire in a theme, add tests, and teach CI how to run it all. This repo skips that part.

It gives you one Expo Router app, three small shared packages, and enough guardrails to keep the
boundaries honest.

## What is in the box

- `apps/expo` — the Expo app, routes, screens, and native configuration
- `packages/theme` — semantic light and dark tokens
- `packages/ui` — accessible React Native building blocks styled with Unistyles
- `packages/utils` — plain TypeScript helpers with no React Native dependency
- Jest, React Native Testing Library, ESLint, Prettier, Turborepo, and GitHub Actions
- A root recovery screen, provider-neutral error reporting seam, and production config guards
- Manual-by-default EAS production delivery and native Maestro smoke workflows
- A concise `AGENTS.md` that gives coding agents the same workspace rules

The starter targets Expo SDK 57, React Native 0.86, Node 24, and pnpm 10. Workspace packages are
consumed from source, so editing a button does not require a separate package build before Metro can
see it.

## Get moving

Prefer GitHub's **Use this template** button so the new project gets its own history and `origin`.
If you clone manually, replace the starter remote before the first push:

```sh
git clone git@github.com:assalabs/expo-turbo-starter.git acme-mobile
cd acme-mobile
git remote rename origin upstream
git remote add origin git@github.com:YOUR_ACCOUNT/acme-mobile.git
```

Create the destination repository before adding its remote. Then activate the pinned toolchain
before running pnpm for the first time:

```sh
nvm install
nvm use
corepack enable
corepack install
```

Initialize and verify the project:

```sh
pnpm run setup
pnpm install --frozen-lockfile
pnpm check
pnpm ios
```

The setup script asks for your package scope, app name, URL scheme, and native identifiers. It also
updates the README and agent-guidance titles, and it can run without prompts:

```sh
pnpm run setup --yes \
  --repo-name acme-mobile \
  --scope @acme \
  --app-name "Acme Mobile" \
  --app-slug acme-mobile \
  --app-scheme acme-mobile \
  --ios-bundle-id com.acme.mobile \
  --android-package com.acme.mobile
```

Commit the generated `.template-initialized.json` file. It records the template version and the
non-secret choices made during setup, and running the command again with the same values is safe.

## SellerDesk authentication

Signup collects a display name, email and password. Business name belongs in workspace onboarding.
Business contact details, invoice address, GST details and channel connections belong in workspace
settings. Workspace membership and roles will be assigned by the server when those flows are added.

For local development, copy `apps/api/.env.example` to `apps/api/.env`. Set
`DATABASE_URL` to your development PostgreSQL database and generate `BETTER_AUTH_SECRET` with
`openssl rand -base64 32`. Set `REDIS_URL` to the Redis TCP connection URL. Managed TLS endpoints
use `rediss://`. Set `BETTER_AUTH_URL` to the externally reachable API origin and
`CORS_ORIGIN` to the Expo web origin. Match `APP_SCHEME` to the Expo build's scheme.
Set `EXPO_PUBLIC_API_URL` in `apps/expo/.env` to the API origin, using a host the device can reach.
The web app and API should use the same site so browsers can send session cookies.

Run `pnpm db:migrate` against a fresh development database, then `pnpm dev`.

If your database already applied `0000_yummy_sabra`, the current migration chain has no in-place
upgrade: `0000_better_auth` creates the `users` table again. If the old database is disposable,
reset it before running `pnpm db:migrate`. Otherwise, point `DATABASE_URL` at a new empty database
and keep the old database intact. This does not transfer existing users or data.

Use a fresh Expo development build on iOS or Android to pick up SecureStore.
Better Auth stores data in `users`,
`sessions`, `accounts`, and `verifications`. Set `NOVU_API_KEY` to enable email signup, verification
and password recovery. Email carries a six-digit code and never a link: each Novu workflow receives
`payload.code`, `payload.subject` and `payload.text`. Configure SendGrid in Novu and use the workflows
named by `NOVU_VERIFICATION_WORKFLOW` (default `account-activation`) and `NOVU_PASSWORD_RESET_WORKFLOW`
(default `password-reset`). A code lasts 10 minutes. Codes are stored as a keyed HMAC of
`BETTER_AUTH_SECRET`, so rotating that secret invalidates codes issued in the previous 10 minutes.
Each address waits 30 seconds between code requests for the same purpose and receives at most five
code emails per purpose each hour. After five code entries within 15 minutes, further entries for
that address and purpose are refused for 15 minutes. A verification code is never issued for an already verified
account, and a stored code cannot sign such an account in. After a code's lifetime, an expired code is
reported as `CODE_EXPIRED` for an address that has an account and as `INVALID_CODE` for one that does
not. This is an accepted tradeoff: sign-up already reveals registration, and the app shows a distinct
expired-code state.

Set both API-side client ID and secret variables for each enabled social provider. Google and
Facebook are the only social providers. Facebook sign-in also requires `NOVU_API_KEY` to send
verification emails. Register `<BETTER_AUTH_URL>/api/auth/callback/google` and
`/api/auth/callback/facebook` at their respective providers. Use the Expo app's configured
URL scheme for native redirects. Email and username sign-in require a verified email.

Facebook returns no email for some accounts, such as phone-number-only ones. For those, sign-in
creates the user with a placeholder email shaped `<facebookId>+<randomId>@facebook.invalid`. The
`.invalid` domain is reserved and never receives mail, and `randomId` is a random 128-bit value
so the address cannot be guessed from the public Facebook ID. The placeholder is stored only to
satisfy the unique, required `users.email` column. Whenever the backend reads an email from the
database and it ends with `.invalid`, it must return `null` instead, so clients never see or
depend on the placeholder. The user can add a real email later from their profile.

Login sessions are stored in PostgreSQL with Better Auth's short-lived cookie cache enabled.
Admin authorization checks read the current session from PostgreSQL. Auth rate-limit
counters use fixed windows and are shared across API processes through Redis. The endpoint must allow writes and
the limiter's scripting commands (`EVAL` and `EVALSHA`). Set `REDIS_RATE_LIMIT_PREFIX` per
environment when sharing a Redis instance. Better Auth's endpoint throttling fails open: if the Redis
check fails, that request is allowed and an error is logged. The code cooldown, hourly cap and attempt
lockout do not fail open. A Redis error there returns a generic 500 (`internal_error`), so a Redis outage
stops code sends and code entry rather than leaving them unlimited. Direct connections use the Bun connection address. When deploying behind a trusted reverse proxy, set
`AUTH_TRUSTED_PROXY_IP_HEADER` to the single-address header the proxy overwrites on every request.
Use that setting only when clients can reach the API exclusively through the proxy.

### Admin user list

Apply the user-role migration before starting the API. Every signup receives the `user` role.
To grant platform admin access, a database operator can promote an account they have verified:

```sql
UPDATE public.users SET role = 'admin' WHERE id = '<verified-user-uuid>';
```

Refresh the app session after promotion and open `/admin`. The screen fetches users from
`GET /api/auth/admin/users`. Platform admin access is independent of
workspace membership and only grants access to the current read-only user list.

## The one rule that matters

Dependencies point toward the app:

```text
theme ─┐
       ├─> ui ─> expo
utils ─┘       └> expo
```

Shared packages do not import app code, and consumers use package entrypoints instead of reaching
into another workspace's `src` directory. Route files stay thin; screen bodies live in `src/screens`.

That is most of the architecture. The reasoning and tradeoffs are in
[docs/architecture.md](docs/architecture.md).

## Working with coding agents

[`AGENTS.md`](AGENTS.md) is the short, canonical working agreement for coding agents: where code
belongs, which commands to use, and what must pass before a change is done. Keep project truth there
instead of copying the same instructions into a collection of tool-specific files.

For extra Expo-specific guidance, Codex users can optionally install Expo's official marketplace
plugin with `codex plugin add expo@openai-curated`. The plugin is maintained outside the repository,
so it can update without vendoring Expo's skill files into each project.

To let an agent verify UI changes on a simulator or emulator, optionally install
[Argent](https://www.npmjs.com/package/@swmansion/argent) at the user level with
`npx @swmansion/argent@latest init -y`.

[docs/working-with-agents.md](docs/working-with-agents.md) explains how to prompt against this
starter, review agent work, and adapt the instructions once the template becomes your product.

## Commands you will actually use

| Command                   | What it does                                      |
| ------------------------- | ------------------------------------------------- |
| `pnpm dev`                | Start Metro for the development client            |
| `pnpm ios`                | Build and run the iOS app                         |
| `pnpm android`            | Build and run the Android app                     |
| `pnpm web`                | Start the web app                                 |
| `pnpm test`               | Run every Jest suite                              |
| `pnpm test:watch`         | Watch the app Jest suite                          |
| `pnpm test:coverage`      | Write coverage reports for every workspace        |
| `pnpm audit:dependencies` | Audit dependencies with documented exceptions     |
| `pnpm generate`           | Generate a shared package                         |
| `pnpm lint`               | Lint every workspace                              |
| `pnpm typecheck`          | Type-check every workspace                        |
| `pnpm check`              | Run the same core quality gate used before a push |
| `pnpm expo:doctor`        | Check Expo dependencies and project health        |
| `pnpm check:workflows`    | Validate EAS YAML against Expo's live schema      |
| `pnpm verify:template`    | Exercise a clean, renamed template copy           |
| `pnpm export:web`         | Produce a static web export                       |
| `pnpm clean`              | Remove generated caches, builds, and coverage     |

Run commands from the repository root. Node and pnpm versions are pinned in `.nvmrc` and
`package.json`. The audit exceptions and their review dates are documented in
[`SECURITY.md`](SECURITY.md).

## A note about Expo Go

The UI package uses Unistyles, which includes native code. Use the development build created by
`pnpm ios` or `pnpm android`; this starter is not an Expo Go project. See the
[Unistyles Expo guide](https://www.unistyl.es/v3/start/getting-started/) if you are new to that
workflow.

Expo handles pnpm monorepos without legacy Metro overrides, so there is no custom `watchFolders`
configuration hiding in the repo. The [Expo monorepo guide](https://docs.expo.dev/guides/monorepos/)
has the details.

## Grow the workspace

Generate a plain TypeScript package:

```sh
pnpm generate package analytics
```

Or generate a package prepared for React Native code and `jest-expo` tests:

```sh
pnpm generate package maps --kind react-native
```

The generator reads the current workspace scope, so an initialized `@acme` repo creates
`@acme/analytics` rather than leaking the starter scope. It creates the package manifest,
TypeScript and Jest configuration, public entrypoint, and a colocated starter test. It never runs
`pnpm install` and refuses to touch an existing directory.

After generating a package, run `pnpm install`, replace the todo test with its first real behavior,
and finish with `pnpm check`. Run `pnpm generate --help` for the available options.

## Testing

Tests live beside the code they exercise as `*.test.ts` or `*.test.tsx`:

- theme and utils run in a Node environment with `ts-jest`
- UI and app tests use `jest-expo` and React Native Testing Library
- CI keeps package tests and app tests separate, so failures are easy to place
- CI enforces coverage thresholds and exercises a freshly renamed template through native prebuild
- native-impacting pull requests compile Android and iOS projects, not just JavaScript

Prefer behavior and accessibility assertions over snapshots. If you change Expo dependencies or
configuration, run `pnpm expo:doctor`, `pnpm export:web`, and `pnpm audit:dependencies` before
opening a pull request.

## Make it yours

The starter is deliberately missing authentication, an API client, state management, an analytics
vendor, and a folder full of pretend product code. Add those when your app asks for them. The root
error boundary reports through a small app-owned adapter so the eventual observability vendor does
not leak into shared packages.

Non-secret Expo values live in `apps/expo/app.config.ts` with local fallbacks. Copy
`.env.example` to `.env` when you need overrides, and add `EAS_PROJECT_ID` only after creating an EAS
project.

Before shipping, configure the EAS environments and release workflows described in
[docs/releasing.md](docs/releasing.md). Production config refuses placeholder native identifiers or
a missing EAS project ID. The workflows stay manual until a generated app is deliberately linked.

This repository is versioned independently from generated apps. GitHub templates are one-time
copies, so use [`CHANGELOG.md`](CHANGELOG.md) and [docs/upgrading.md](docs/upgrading.md) to carry
future starter improvements into existing projects intentionally.

Want package versions and changelogs? Changesets is not installed by default, but
[docs/adding-changesets.md](docs/adding-changesets.md) walks through the private-package and npm
publishing setups.

Found a rough edge or have a useful idea? Read [CONTRIBUTING.md](CONTRIBUTING.md) and open an issue or
pull request. Please report security problems through [SECURITY.md](SECURITY.md), not a public issue.

MIT licensed. Go make something good.
