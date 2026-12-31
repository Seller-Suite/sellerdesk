import { Box, Button, Card, SkeletonRow, Text } from '@repo/ui';

import { ORDER_DETAIL_STRINGS } from '../constants';

export type OrderDetailLoadingProps = {
  /** Returns to where the seller came from; shown beside the placeholder so a slow read never traps them. */
  onBack?: () => void;
};

/** Placeholder rows shown while the order loads, announced as one busy region, with a way back when one is given. */
export function OrderDetailLoading({ onBack }: OrderDetailLoadingProps) {
  return (
    <Box className="gap-4">
      {onBack ? (
        <Box className="flex-row">
          <Button
            label={ORDER_DETAIL_STRINGS.backLabel}
            onPress={onBack}
            size="sm"
            testID="order-detail-loading-back"
            variant="secondary"
          />
        </Box>
      ) : null}
      <Box
        accessible
        accessibilityLabel={ORDER_DETAIL_STRINGS.loading}
        accessibilityRole="progressbar"
        className="gap-4"
        testID="order-detail-loading"
      >
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </Box>
    </Box>
  );
}

export type OrderDetailMessageProps = {
  title: string;
  body: string;
  /** A recovery the screen can offer: a retry for a failed read, or a way back to the order list. */
  action?: { label: string; onPress: () => void };
  testID?: string;
};

/** A full-width message for a missing, forbidden or failed order, with at most one recovery action. */
export function OrderDetailMessage({ title, body, action, testID }: OrderDetailMessageProps) {
  return (
    <Card className="gap-3 p-4 lg:p-5" testID={testID}>
      <Text accessibilityRole="header" variant="title">
        {title}
      </Text>
      <Text className="text-muted-foreground" variant="body">
        {body}
      </Text>
      {action ? (
        <Box className="flex-row">
          <Button label={action.label} onPress={action.onPress} size="sm" variant="secondary" />
        </Box>
      ) : null}
    </Card>
  );
}
