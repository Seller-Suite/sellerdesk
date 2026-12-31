import type { ApprovedTemplate } from '@repo/contracts';
import { Banner, Box, Button, EmptyState, ListRow, SkeletonRow, Text } from '@repo/ui';

import { templateChooserStrings as strings } from './strings';
import { describeLoadError } from './utils';

type TemplateListProps = {
  items: ApprovedTemplate[];
  pending: boolean;
  failed: boolean;
  error: unknown;
  hasFilters: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  lastSyncedLabel?: string;
  onRetry: () => void;
  onClearFilters: () => void;
  onMore: () => void;
  onPick: (template: ApprovedTemplate) => void;
};

// Show the loading, failed, empty, no-match or paged list state of the approved templates.
export function TemplateList({
  items,
  pending,
  failed,
  error,
  hasFilters,
  hasMore,
  loadingMore,
  lastSyncedLabel,
  onRetry,
  onClearFilters,
  onMore,
  onPick,
}: TemplateListProps) {
  if (pending) {
    return (
      <Box
        accessibilityLabel={strings.loading}
        accessibilityRole="progressbar"
        accessibilityState={{ busy: true }}
        accessible
        className="gap-1"
      >
        <Box
          accessibilityElementsHidden
          className="gap-1"
          importantForAccessibility="no-hide-descendants"
        >
          {[0, 1, 2, 3].map((row) => (
            <SkeletonRow key={row} />
          ))}
        </Box>
      </Box>
    );
  }
  if (failed) {
    const { message, retryable } = describeLoadError(error);
    return (
      <Box className="gap-3">
        <Banner tone="error">{message}</Banner>
        {retryable ? <Button label={strings.retry} variant="secondary" onPress={onRetry} /> : null}
      </Box>
    );
  }
  if (items.length === 0) {
    return hasFilters ? (
      <EmptyState
        action={{ label: strings.clearFilters, onPress: onClearFilters }}
        description={strings.noMatchDescription}
        title={strings.noMatchTitle}
      />
    ) : (
      <EmptyState
        description={
          lastSyncedLabel
            ? `${strings.emptyDescription} ${lastSyncedLabel}`
            : strings.emptyDescription
        }
        title={strings.emptyTitle}
      />
    );
  }
  return (
    <Box className="gap-1">
      {items.map((template) => (
        <ListRow
          accessibilityLabel={strings.rowLabel(
            template.name,
            template.language,
            template.sendable ? undefined : strings.notSendable
          )}
          key={template.id}
          onPress={() => onPick(template)}
          subtitle={
            template.sendable
              ? (template.bodyText ?? strings.noPreviewText)
              : `${strings.notSendable} · ${template.bodyText ?? strings.noPreviewText}`
          }
          title={template.name}
          trailing={
            <Text className="text-muted-foreground" variant="caption">
              {template.language}
            </Text>
          }
        />
      ))}
      {hasMore ? (
        <Button
          label={strings.loadMore}
          loading={loadingMore}
          onPress={onMore}
          variant="secondary"
        />
      ) : null}
    </Box>
  );
}
