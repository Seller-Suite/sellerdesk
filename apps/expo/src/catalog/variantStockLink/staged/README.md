# Staged catalog to variant ledger host (W41)

The feature is staged through the actual Products route, with the feature flag still literally
false. The ordinary product and variant views are unchanged while it is off. The preserved
`hostWiring.patch` is a historical artifact, superseded by the actual guarded wiring; do not
apply it. The existing catalog/StockHistory dispatch guards are reused.

- The staged host requires a settled coherent user/session, the same current workspace selection,
  exact catalog identity and current member/permission proof from the existing typed capability
  reader. It compares current client/permission/actor and member; it does not enable or require
  any write flags. The capability GET is admitted only after explicit host authorization
  and connectivity are ready.
- The canonical route captures the exact current root session proof and workspace selection
  receipt (including the session, user, authenticated client, workspace and current grants), and
  compares them synchronously with each read and retained callback. The staged capability hook
  also receives the authoritative connection source, never a compatibility fallback. An earlier
  root/selection/connection generation cannot re-admit a retired request or navigation action.
  The true-gate test host is synthetic; this is not a rollout authorization.
- The default connection proof is browser-only, current online and known. Native and SSR remain
  refused until W27's actual native connectivity policy and initialization are integrated. No
  root provider or connectivity flag changes are made here.
- `LinkedProductVariants` renders no rows and calls no private GET when the route gate is off
  or member/connection/session/selection proof is absent or unsettled. Current proof is checked
  before and after each variant/history request and before retained retry, paging and navigation.
  The view is keyed by the exact opening scope including member; same-ID return never resurrects
  a retired view. A real capability HTTP 401/403/404 is relayed directly to the original
  outer authorization visit, even if the per-attempt capability reader unmounted; late
  refusal cannot disappear on the next connectivity opening.
- History deliberately uses the existing bounded typed no-store stock movements GET, exact loaded
  variant ID, opaque cursor, signed movement deltas and existing redaction policy. It never infers
  a trend, snapshot balance, customer detail or stock write. No selection is sent in a navigation URL.

The mounted staged branch is tested through the real Products route with synthetic current
root/session/selection receipts and a typed synthetic GET-only transport, both narrow and wide.
The production `VARIANT_STOCK_LINK_ENABLED` remains false; unknown native connectivity remains
refused. Reverify physical platform connectivity and current actor authorization before any
separately approved rollout. No stock write or seed data is involved.

```sh
pnpm --filter @repo/expo test -- __tests__/catalog/variantStockLink
```

The existing variant/stock-history typed contract and database implementation are reused, not
duplicated. Feature tests drive the existing client through synthetic transport, narrow/wide
views, gate-off and unsettled states, actual staged capability reader, member/client/permission
change, retained handles, same-visit denial and wrong-variant rejection. They are not physical
device, new database, actual account-list, or release verification. No provider, stock change,
new migration, actual gate or deployment is authorized.

`apps/api/__tests__/db/catalogVariantHistoryJourney.test.ts` also defines real disposable-PG
acceptance for the existing typed product → variant → stock ledger journey, opaque paging,
cross-variant and cross-tenant scope, redaction, and a membership rebind between reads. It
belongs to the existing guarded test harness and has no new schema or runtime route. Run
with the repository's loopback test-database configuration in CI; do not use a production or
shared database. No PostgreSQL execution is claimed by authoring these tests.
