import { Text } from '@repo/ui';

import { AttachmentTray } from './attachmentTray';
import type { AttachmentDownloadParams, AttachmentTrayItem } from './types';
import { useAttachmentDownload } from './useAttachmentDownload';

/** Staged composition seam; the central Inbox owner must supply actual current authenticated scope and policy. */
export function GuardedAttachmentTray({
  attachments,
  ...params
}: AttachmentDownloadParams & { attachments: readonly AttachmentTrayItem[] }) {
  const view = useAttachmentDownload(params);
  if (!view.canRead) {
    return (
      <Text accessibilityRole={view.isDenied ? 'alert' : undefined}>
        {view.isDenied
          ? 'Attachments are not available to this account.'
          : 'Attachments are not available right now.'}
      </Text>
    );
  }
  const allowed = new Set((params.scope?.attachmentIds ?? []).map((id) => id.toLowerCase()));
  return (
    <AttachmentTray
      attachments={attachments.filter((item) => allowed.has(item.id.toLowerCase()))}
      downloads={view.downloads}
      onOpen={view.open}
    />
  );
}
