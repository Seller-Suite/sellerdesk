import { Icon, Pressable, Text } from '@repo/ui';
import type { Insets } from 'react-native';

import { BACK_LINK_ARROW_SIZE } from './constants';

export type BackLinkProps = {
  label: string;
  onPress: () => void;
  /** Extra touch area around the 19px row; omitted by default, so existing pages are unchanged. */
  hitSlop?: Insets | number;
};

// Navigation link with a leading arrow; the accessible name is the visible label.
// The optional hitSlop widens the touch target without changing the Figma row size.
export function BackLink({ hitSlop, label, onPress }: BackLinkProps) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="link"
      className="flex-row items-center gap-2 self-start"
      hitSlop={hitSlop}
      onPress={onPress}
    >
      <Icon color="foreground" icon="arrowLeft" size={BACK_LINK_ARROW_SIZE} />
      <Text className="text-primary" variant="label">
        {label}
      </Text>
    </Pressable>
  );
}
