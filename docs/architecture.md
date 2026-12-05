# Architecture

This starter has one architectural rule: dependencies point toward the app.

```text
@repo/theme ─┐
              ├─> @repo/ui ─> @repo/expo
@repo/utils ─┘               └> @repo/expo
```

It is a small rule, but it prevents the monorepo from turning into a knot as the product grows.

## The app owns product decisions

`apps/expo` owns navigation, native configuration, NativeWind setup (Metro transformer and `global.css`), and app-wide providers.
Expo Router files under `src/app` only connect a URL to a screen. Feature screens live in feature
packages (for example `@repo/auth`) and the route re-exports them; only app-shell screens such as
the root error boundary stay under `src/screens`.

The app is also the right home for choices that are not universal: API base URL configuration,
state management, analytics, feature flags, and error reporting.

## The API and data layer

`apps/api` is a Hono service that runs on Bun. Its `app.ts` exports `AppType`, and
`@repo/api-client` imports that type only (never the runtime) to build a typed Hono RPC client.
`@repo/contracts` holds the Zod schemas shared by the API and the app, and `@repo/database` holds the
server-only Drizzle schema, client and migrations. `apps/expo` and the feature packages never import
`@repo/database`.

```text
@repo/contracts ─┬─> @repo/api ─(type only)─> @repo/api-client ─> @repo/expo
@repo/database ──┘                                  @repo/auth ─> @repo/expo
```

Better Auth handles identity and sessions under `/api/auth` and uses Drizzle for private auth tables.
Expo uses browser cookies on web and SecureStore on native. Workspace authorization is a separate
server concern. The Better Auth decision supersedes the Supabase Auth assumptions in the inbox
planning documents.

The root Expo Router error boundary renders an app-owned recovery screen and reports through
`src/observability/errorReporter.ts`. Its default implementation is deliberately a no-op. Configure
that adapter when the product selects an observability vendor; keep vendor SDKs out of shared UI and
avoid exposing raw error messages to users.

### Business category rollout

Migration `0009_blushing_mac_gargan` converts legacy category codes to display labels. Schedule the cutover with workspace creation paused. Drain old API instances and take a database backup before applying the migration. Deploy the updated API and make the updated setup form available before reopening workspace creation. Retire or require refresh of old setup clients, since they can still submit legacy codes as free text to the new API.

Treat the migration as forward-only once the new API has accepted free-text categories. Rolling the API back after that point requires a compatible build or a plan to preserve and reconcile the new data before restoring the old constraint.

## Packages have one job

`@repo/theme` contains semantic design tokens and the typed light and dark themes. It has no React
or React Native dependency.

`@repo/utils` contains runtime-independent TypeScript helpers. If a helper needs a native module,
it does not belong here.

`@repo/ui` turns the theme into accessible React Native primitives. It may depend on theme and
utils, but it never registers global themes or imports from the app.

All internal imports go through package entrypoints. Deep imports save a few keystrokes today and
make package boundaries imaginary tomorrow.

## Why packages export source

The workspace packages are private and used only by apps in this repo, so their exports point at
TypeScript source. Metro and TypeScript can consume that source directly, which keeps local changes
fast and avoids a second build process during development.

The package `build` scripts are still useful: they validate each package boundary with TypeScript.
If a package is ever published to npm, give it a real output directory and an explicit publishing
contract instead of quietly changing the private-package setup.

## Why there is no custom Metro config

Modern Expo understands pnpm workspaces. Legacy `watchFolders`, `extraNodeModules`, and forced module
resolution usually hide dependency mistakes and make upgrades harder, so this repo starts without
them. Add Metro configuration only for a concrete app requirement.

## Why Jest is configured per workspace

The packages do not all run in the same environment. Theme and utils use a plain Node test setup;
UI and the app use `jest-expo` and React Native Testing Library. Keeping those configs local means a
package can explain its own runtime instead of inheriting one giant root mock file.

CI runs shared-package tests and app tests in separate jobs for the same reason: a red check should
tell you where to start looking.

## Adding to the workspace

For a package, start with `pnpm generate package <name>`. Use the `react-native` kind only when the
package needs React Native or Expo APIs. Add internal dependencies with `workspace:*` and export only
the public entrypoint.

For another app, keep its routes and theme registration app-owned. Add app-specific Expo, Babel,
Jest, and EAS configuration rather than teaching shared packages about a particular consumer.

Then run `pnpm install`, `pnpm check`, and—for app or dependency changes—`pnpm expo:doctor`.
Production app configuration also requires real native identifiers and an EAS project ID; the config
fails closed instead of allowing a placeholder build to ship.
