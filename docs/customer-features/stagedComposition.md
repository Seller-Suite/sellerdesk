# P0-18 staged customer profile, tags, and notes composition

This candidate unifies the existing customer profile edit, tag association, and read-only notes
contracts, clients, server modules, and controlled UI. The actual customer directory and its recent
order navigation remain unchanged. The ordinary API composition mounts none of these staged
routes. No provider, identity, erasure, note mutation, audit, or retention policy is activated.

## Exact authority and revision

- Profile edit and its private recovery read require the actual authenticated workspace member
  with both inbox read and customer write permission, and the expected member and user must
  narrow that actor. The edit recovery snapshot is deliberately separate from the directory
  detail, which omits version and location. A server snapshot carries the exact user, member,
  workspace, customer, and revision.
- Profile and tag edits lock workspace, member, customer (no-key-update) in that order, and
  compare the same persisted customer version before altering metadata. Only a changed edit or
  changed tag association increments the version. Notes are a read-only separate scoped page.
- The controlled staged composition compares the profile and assigned-tag revision, serializes
  local mutations through a shared opening authority, and requires fresh authoritative reload
  after any tag write or profile success/conflict/uncertainty. A retired opening cannot release
  a pending shared claim; old real refusals must invalidate the original root visit. No retries.
- Read-only notes expose no historical author identity; their creation, editing and deletion,
  author policy, and retention remain held.

## Integration and activation prerequisites

The new factory is used only by synthetic tests. Its CORS demonstration allows the configured
synthetic origin and expected-member/user headers and DELETE while refusing a foreign origin.
Production CORS is intentionally unchanged; a later integration must review the existing global
CORS allowlist, middleware ordering, exact request surface, and independent normal CI.

The actual directory screen currently lacks a canonical current member/connection proof and
actor-bound version/location read. A future real host must construct exact unique openings from
live root/session/client/workspace/member/selection/connection proof, provide a sticky refusal
latch owned by the root visit, and construct a replacement opening only after explicit coherent
reload. At no point may a stale directory row supply a version or an unknown outcome imply that
the server did not commit. Future link/erasure mutations must coordinate the customer revision and
lock ordering; no new customer/guest link or identity behavior is implemented here.

The shared contract and SDK indexes expose the staged types, while the API entry exports only
the staged client type. This candidate must receive independent source and actual required CI
review before normal merge. No production write or read mount is included.
