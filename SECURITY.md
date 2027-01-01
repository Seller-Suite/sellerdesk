# Security Policy

## Supported versions

Security fixes are applied to the latest commit on `main`. This starter does not maintain security
patch branches for older generated projects; generated applications should keep Expo and other
dependencies current.

## Report a vulnerability

Do not open a public issue for a suspected vulnerability.

Use GitHub's **Report a vulnerability** action on the repository's Security page when private
vulnerability reporting is enabled. Include the affected files or versions, reproduction steps,
impact, and any suggested mitigation. If private reporting is unavailable, contact a repository
maintainer privately through a verified profile without including sensitive details in a public
thread.

Maintainers should acknowledge a report within seven days and coordinate disclosure after a fix is
available. Please allow a reasonable remediation window before publishing details.

## Dependency audit exceptions

### Expo Router URL decoder

Expo Router 57 still depends on CommonJS `query-string@7.1.3`, which requests an affected
`decode-uri-component` version (`CVE-2026-45822` / `GHSA-vcc3-ghjq-m6fr`). The scoped override
selects the fixed `decode-uri-component@0.5.0`. A one-line pnpm patch reads its ESM default export
from `query-string`, preserving the query-string API used by Expo Router. Jest transforms that
decoder, and routing dependency tests cover query round trips and bounded malformed-input parsing.
This advisory is fixed, not suppressed. Remove the patch and override when Expo Router adopts a
compatible fixed decoder upstream.

### Removed image-size exceptions

`pnpm audit:dependencies` remains a blocking CI gate with no ignored advisories. The two
`image-size` denial-of-service exceptions that were previously listed in
`pnpm.auditConfig.ignoreCves` were removed on **2026-12-28** because they are obsolete:

- `CVE-2025-71329` / `GHSA-5p2g-fcmc-qvqq`
- `CVE-2025-71330` / `GHSA-w3rx-r6r6-pgpr`

GitHub's advisory database now lists `image-size` 2.0.3 as the first patched npm release for both
advisories, and `pnpm-lock.yaml` has no `image-size` entry, so neither advisory applies to the
resolved dependency graph. Do not re-add these entries unless `image-size` returns to the lockfile
at a vulnerable version.

### Adding a future audit exception

Prefer upgrading or adding a scoped `pnpm.overrides` entry over ignoring an advisory. When an
exception is unavoidable, add it to `pnpm.auditConfig.ignoreCves` (or `ignoreGhsas`) and document it
in this file in the same pull request. Each record must state:

- the advisory IDs, severity, affected package and the dependency path that pulls it in;
- why the exposure is limited and why no patched compatible release can be used yet;
- the owner, which is the starter maintainers unless a named maintainer is assigned;
- the date the advisory was last checked and a review date no more than 30 days later;
- the removal criterion, such as the upstream release that fixes it.

On or before the review date, recheck the advisory and the dependency path, then either renew the
record with a new date or remove the exception. Remove an exception as soon as a patched release is
available or the package leaves `pnpm-lock.yaml`.

## License review exceptions

GPL and AGPL licenses remain disallowed. The automated GitHub dependency-review license check is
currently unavailable for this private repository and has been removed. CI does not currently
enforce this license policy automatically. The blocking `pnpm audit:dependencies` and secret scan
remain in CI. One documented exception remains:

- `node-forge` declares `(BSD-3-Clause OR GPL-2.0)`. A dual license lets the user choose, and this
  starter uses it under BSD-3-Clause. It arrives through the Expo CLI as development tooling and is
  not bundled into applications.

Recheck this entry when `node-forge` changes its license expression or leaves the dependency graph.
