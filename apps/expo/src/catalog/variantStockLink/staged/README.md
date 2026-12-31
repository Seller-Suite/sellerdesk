# Staged catalog to variant ledger host (W41)

The feature and its tests are owned here; `hostWiring.patch` is **not applied**. The existing
Products screen continues to use its ordinary product and variant views. The optional dispatch
guard additions to the existing catalog variants reader and StockHistory do not change ordinary
callers.

- The staged host requires a settled coherent user/session, the same current workspace selection,
  exact catalog identity and current member/permission proof from the existing typed capability
  reader. It compares current client/permission/actor and member; it does not enable or require
  any write flags. The capability GET is admitted only after explicit host authorization
  and connectivity are ready.
- The external host must supply `selectionCurrent` from the canonical W20/W30 account-bound
  workspace list/selection. It must be an imperative current proof, not an assumed membership or
  a constant true. W33's authoritative capability snapshot must land before this route is enabled.
  The central capability reader additionally needs an immediate pre-dispatch check of the live
  attempt, signal, selection and connectivity; a settled render alone is not enough for a
  request scheduled by a retired attempt.
- The default connection proof is browser-only, current online and known. Native and SSR remain
  refused until W27's actual native connectivity policy and initialization are integrated. No
  root provider or connectivity flag changes are made here.
- `LinkedProductVariants` renders no rows and calls no private GET when the route gate is off
  or member/connection/session/selection proof is absent or unsettled. Current proof is checked
  before and after each variant/history request and before retained retry, paging and navigation.
  The view is keyed by the exact opening scope including member; same-ID return never resurrects
  a retired view. Real same-visit access denial closes the parent latch.
- History deliberately uses the existing bounded typed no-store stock movements GET, exact loaded
  variant ID, opaque cursor, signed movement deltas and existing redaction policy. It never infers
  a trend, snapshot balance, customer detail or stock write. No selection is sent in a navigation URL.

The staged patch contains a parent session-readiness correction and the conditional host link,
preserving the ordinary variant view when the link is off. It does not supply an ownership
proof or enable `VARIANT_STOCK_LINK_ENABLED`. The central W20/W30/W33/W27 integration must
wire those facts and reverify actual scope, patch preimages and the parent host against then-current
main. The route cannot be activated by applying this patch alone.

```sh
git apply --check apps/expo/src/catalog/variantStockLink/staged/hostWiring.patch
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
