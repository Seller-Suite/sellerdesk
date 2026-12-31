import { Box, Button, Text, useIsWideLayout } from '@repo/ui';

import { ATTACHMENT_ACTION_CLASS } from './constants';
import { ATTACHMENT_TRAY_STRINGS } from './strings';
import type { AttachmentDownloadState, AttachmentTrayItem, AttachmentTrayProps } from './types';
import { describeAttachmentRow, readDownloadState } from './utils';

type AttachmentRowProps = {
  item: AttachmentTrayItem;
  state: AttachmentDownloadState;
  isWide: boolean;
  onOpen: (attachmentId: string) => void;
};

// One attachment: its kind, safe name, size and copy state, with Open when it can be opened and Retry after a failed open.
function AttachmentRow({ item, state, isWide, onOpen }: AttachmentRowProps) {
  const row = describeAttachmentRow(item, state);
  // On a phone-width row each action shares the full width; on a laptop-width row it keeps its own width.
  const actionClass = isWide ? ATTACHMENT_ACTION_CLASS : `${ATTACHMENT_ACTION_CLASS} flex-1`;
  return (
    <Box
      role="listitem"
      className={
        isWide
          ? 'flex-row items-center justify-between gap-4 rounded-md border border-border bg-card p-3'
          : 'gap-3 rounded-md border border-border bg-card p-3'
      }
      testID={`attachment-row-${item.id}`}
    >
      <Box className="min-w-0 flex-1 gap-1">
        {row.kindLabel ? (
          <Text className="text-muted-foreground" variant="caption">
            {row.kindLabel}
          </Text>
        ) : null}
        <Text accessibilityLabel={row.accessibleName} numberOfLines={1} variant="bodyCompact">
          {row.name}
        </Text>
        {row.sizeLabel ? (
          <Text className="text-muted-foreground" variant="caption">
            {row.sizeLabel}
          </Text>
        ) : null}
        {row.notice ? (
          <Text
            accessibilityLiveRegion="polite"
            className={row.notice.tone === 'error' ? 'text-destructive' : 'text-muted-foreground'}
            variant="caption"
          >
            {row.notice.text}
          </Text>
        ) : null}
      </Box>
      {row.canOpen || row.canRetry ? (
        <Box className="flex-row gap-2">
          {row.canOpen ? (
            <Button
              accessibilityLabel={ATTACHMENT_TRAY_STRINGS.openAccessibilityLabel(
                row.accessibleName
              )}
              className={actionClass}
              label={ATTACHMENT_TRAY_STRINGS.openLabel}
              loading={row.isOpening}
              onPress={() => onOpen(item.id)}
            />
          ) : null}
          {row.canRetry ? (
            <Button
              accessibilityLabel={ATTACHMENT_TRAY_STRINGS.retryAccessibilityLabel(
                row.accessibleName
              )}
              className={actionClass}
              label={ATTACHMENT_TRAY_STRINGS.retryLabel}
              onPress={() => onOpen(item.id)}
              variant="secondary"
            />
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * The private attachment tray of one message: a labelled region with one row per attachment, showing its copy state and, for a
 * copied one, an Open action and the outcome of the last open. Nothing here is uploadable, and no URL is ever rendered.
 */
export function AttachmentTray({ attachments, downloads, onOpen }: AttachmentTrayProps) {
  // Compact stacked rows on phone-width windows, and inline actions on laptop-width ones.
  const isWide = useIsWideLayout();
  return (
    <Box
      accessibilityLabel={ATTACHMENT_TRAY_STRINGS.label}
      role="region"
      className="gap-3"
      testID={isWide ? 'attachment-tray-wide' : 'attachment-tray-narrow'}
    >
      <Box className="gap-1">
        <Text accessibilityRole="header" variant="label">
          {ATTACHMENT_TRAY_STRINGS.label}
        </Text>
        <Text className="text-muted-foreground" variant="caption">
          {ATTACHMENT_TRAY_STRINGS.privacyNotice}
        </Text>
      </Box>
      {attachments.length === 0 ? (
        <Text className="text-muted-foreground">{ATTACHMENT_TRAY_STRINGS.empty}</Text>
      ) : (
        <Box role="list" className="gap-2">
          {attachments.map((item) => (
            <AttachmentRow
              isWide={isWide}
              item={item}
              key={item.id}
              onOpen={onOpen}
              state={readDownloadState(downloads, item.id)}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}
