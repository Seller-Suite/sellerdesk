# 08 — Roles and permissions

> Status: PLAN. Specification only. Nothing is built.
> Origin: user answer to Q-39 (teammates can be given roles such as moderator, like GitHub). Platform support access to inboxes was considered and removed (Q-41): support that needs to see a user's inbox is done by a video call.

## 1. Workspace roles (GitHub-style)

Roles are fixed names stored on `workspace_members.role`. **Code never checks a role name**: it checks a **permission**. The role → permission table lives in one file (`@repo/contracts`, `permissions.ts`), so changing what a role can do is a one-file change with a test, not a hunt through routes. Adding a new role name needs one database check-constraint migration (DB-5: text plus check).

| Role        | Meaning                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`     | Full control of the workspace, including making other owners and removing admins. At least one active owner must always exist.                                    |
| `admin`     | Runs the workspace day to day: members (up to moderator), channels, settings, customer erasure. Cannot change owners or other admins.                             |
| `moderator` | Trusted teammate: everything an agent can do, plus managing shared content (quick replies) and seeing the member list. Cannot connect channels or manage members. |
| `agent`     | Handles conversations: reads, replies, resolves, notes, customer details.                                                                                         |

### 1.1 Permission registry and default matrix

| Permission             | owner | admin | moderator | agent | Used by                                                                            |
| ---------------------- | :---: | :---: | :-------: | :---: | ---------------------------------------------------------------------------------- |
| `inbox.read`           |   ✓   |   ✓   |     ✓     |   ✓   | list, thread, counts, customer panel, attachments                                  |
| `inbox.reply`          |   ✓   |   ✓   |     ✓     |   ✓   | send, private notes, retry, resolve, reopen, read/unread, needs-action             |
| `customers.write`      |   ✓   |   ✓   |     ✓     |   ✓   | create/link/edit customer, tags, notes                                             |
| `customers.erase`      |   ✓   |   ✓   |           |       | erase a customer                                                                   |
| `orders.read`          |   ✓   |   ✓   |     ✓     |   ✓   | list and open orders of the workspace (no per-member scoping)                      |
| `orders.recordPayment` |   ✓   |   ✓   |     ✓     |   ✓   | record a manual payment on an order (gated by `ORDERS_CREATE_ENABLED`)             |
| `orders.recordRefund`  |   ✓   |   ✓   |           |       | record a manual refund on an order (gated by `ORDERS_CREATE_ENABLED`)              |
| `quickReplies.manage`  |   ✓   |   ✓   |     ✓     |       | create/edit/delete quick replies                                                   |
| `members.view`         |   ✓   |   ✓   |     ✓     |   ✓   | member list                                                                        |
| `members.invite`       |   ✓   |   ✓   |           |       | create/revoke invitations (roles up to moderator for admin)                        |
| `members.manage`       |   ✓   |   ✓   |           |       | change role, remove member (within the rules below)                                |
| `channels.manage`      |   ✓   |   ✓   |           |       | connect, disconnect, health                                                        |
| `workspace.settings`   |   ✓   |   ✓   |           |       | name, timezone                                                                     |
| `plan.view`            |   ✓   |   ✓   |     ✓     |   ✓   | plan and usage                                                                     |
| `plan.purchase`        |   ✓   |   ✓   |           |       | buy or change the billing account's plan through the gateway (DEFERRED, `07` §6.3) |
| `workspace.owner`      |   ✓   |       |           |       | grant/remove `owner` and `admin`, future workspace deletion                        |

The matrix above is the default (confirmed by the user on 2026-12-05, Q-43). Member listing and own-membership actions (leave) are open to every active member. `plan.purchase` was added on 2026-12-07 (D-64): owner and admin only, so a moderator or agent cannot buy a plan.

### 1.2 Who can change whose role

| Actor                | Can assign                             | Can change or remove                          |
| -------------------- | -------------------------------------- | --------------------------------------------- |
| `owner`              | `owner`, `admin`, `moderator`, `agent` | anyone, except the last active owner          |
| `admin`              | `moderator`, `agent`                   | members currently `moderator` or `agent` only |
| `moderator`, `agent` | nothing                                | themselves only (leave)                       |

An invitation carries a role the inviter may assign. Nobody can promote above their own level. Billing stays with the creator's billing account whichever roles change (Q-39); making someone an owner shares control, not billing.

### 1.3 Enforcement

`requireWorkspace` loads the member and the permission set of their role. Routes declare `requirePermission('channels.manage')`; a missing permission returns `403 forbidden`. A non-member or unknown workspace is still `404 workspace_not_found`. The same permission names are sent to the app in `GET /api/workspaces` (`permissions: string[]` for the caller) so the UI can hide or disable controls; the server remains the authority.

## 2. Test cases (RP-T)

1. Each role gets exactly the permissions of §1.1 (table-driven test over the matrix); an unknown permission string fails at compile time.
2. A moderator can create a quick reply and cannot connect a channel (403 `forbidden`); an agent cannot create a quick reply.
3. An admin can assign `moderator` and `agent`, cannot assign `admin` or `owner`, cannot change another admin or an owner.
4. An owner can make another owner; removing or demoting the last owner fails; a role change by a lower role fails.
5. Invitation roles above the inviter's level are rejected.
6. A removed member loses every permission on the next request.
7. A platform admin who is not a member gets 404 `workspace_not_found` for any workspace route, identical to a non-member (platform admin status grants no workspace content access).
8. `plan.purchase` is held by owner and admin only (case 1 covers the matrix). The purchase route (DEFERRED, `07` §6.3) returns 403 `forbidden` for a moderator or agent, and 404 `workspace_not_found` for a non-member.

## 3. Risks

- **Permission drift:** role checks written inline instead of through the permission table. Mitigation: the lint/architecture test in `FND-15` forbids comparing role strings outside `@repo/contracts`, and the matrix test (case 1) fails on any change.
- **Role growth:** adding a role needs a check-constraint migration and a matrix row; both are covered by tests.
