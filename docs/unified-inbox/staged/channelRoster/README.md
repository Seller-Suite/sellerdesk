# Channel roster: staged UI host seam

The channel roster owns its own files and is complete and tested without anything staged here:

- `GET /api/workspaces/:workspaceId/inbox/channels` (own router, mounted ahead of the broader inbox middleware in `apps/api/src/modules/inbox/routes.ts`, with its own fresh actor check);
- the contracts and api-client barrel exports;
- the Expo roster reader and the accessible selector (`apps/expo/src/inbox/channelRoster/`).

What is staged is only the Expo host seam: the edits to the canonical Inbox reader's files (the Filters control and sheet, the inbox keys and the received Inbox screen). Those belong to the central Inbox owner and are **not applied** in this tree.

`01-inbox-ui-host-seam.patch`, from the repository root on top of this commit:

- passes the roster reader's view to `InboxFilterControl` and `InboxFilterSheet`, shows a named channel chip, refreshes the roster when the sheet opens, and applies a channel only through `resolveChannelForApply`;
- adds `inboxKeys.channels` and mounts the reader in `ReceivedInbox`;
- removes the superseded `INBOX_CHANNEL_FILTER_READ_GAP` constant and updates the two existing tests that asserted "dates only";
- adds `inboxChannelFilter.test.tsx`, the integration test through the real Inbox screen;
- adds the channel-filter paragraph to `docs/unified-inbox/04-frontend.md`.

```bash
git apply docs/unified-inbox/staged/channelRoster/01-inbox-ui-host-seam.patch
```

Delete this directory once the patch is applied.
