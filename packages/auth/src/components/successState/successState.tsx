import { View } from 'react-native';
import { Button, Icon, Text } from '@repo/ui';

import { AUTH_HEADING_CLASSES } from '../authFormShell/constants';

/** relaxed keeps 16px below lg and 24px from lg; loose keeps 24px on every layout. */
export type SuccessStateSpacing = 'relaxed' | 'loose';

export type SuccessStateProps = {
  heading: string;
  body: string;
  actionLabel: string;
  onAction: () => void;
  footnote?: string;
  spacing?: SuccessStateSpacing;
};

// Chooses the column and text-block classes for the requested spacing.
function resolveSpacingClasses(spacing: SuccessStateSpacing): {
  column: string;
  textBlock: string;
} {
  return spacing === 'loose'
    ? { column: 'w-full gap-6', textBlock: 'w-full gap-6' }
    : { column: 'w-full gap-4 lg:gap-6', textBlock: 'w-full gap-4 lg:gap-6' };
}

// Confirmation panel: a check in a success circle, the message, a primary action and an optional footnote.
export function SuccessState({
  actionLabel,
  body,
  footnote,
  heading,
  onAction,
  spacing = 'relaxed',
}: SuccessStateProps) {
  const spacingClasses = resolveSpacingClasses(spacing);
  return (
    <View className={spacingClasses.column}>
      <View
        accessibilityElementsHidden
        className="size-14 items-center justify-center rounded-full bg-accent"
        importantForAccessibility="no-hide-descendants"
      >
        <Icon color="foreground" icon="check" size={24} />
      </View>
      <View className={spacingClasses.textBlock}>
        <Text accessibilityRole="header" className={AUTH_HEADING_CLASSES} variant="heading">
          {heading}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {body}
        </Text>
      </View>
      <Button label={actionLabel} onPress={onAction} />
      {footnote ? (
        <Text className="text-muted-foreground" variant="bodyCompact">
          {footnote}
        </Text>
      ) : null}
    </View>
  );
}
