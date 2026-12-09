import { Pressable, Text } from '@repo/ui';

import {
  NARROW_CONNECT_BUTTON_WIDTH,
  WIDE_CONNECT_BUTTON_HEIGHT,
  WIDE_CONNECT_LABEL_SIZE,
} from './constants';
import { inboxStrings } from './strings';

export type ConnectButtonProps = {
  accessibilityLabel: string;
  isWide: boolean;
  onPress: () => void;
};

// Connect button of a channel card: a full-width solid button on wide screens and an outlined pill on narrow ones, as in Figma.
export function ConnectButton({ accessibilityLabel, isWide, onPress }: ConnectButtonProps) {
  if (isWide) {
    return (
      <Pressable
        accessibilityLabel={accessibilityLabel}
        className="min-h-11 w-full items-center justify-center rounded-md border border-primary-edge bg-primary p-2"
        onPress={onPress}
        style={{ height: WIDE_CONNECT_BUTTON_HEIGHT }}
      >
        <Text className="text-primary-foreground" style={WIDE_CONNECT_LABEL_SIZE} variant="label">
          {inboxStrings.connectLabel}
        </Text>
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      className="min-h-11 items-center justify-center rounded-full border border-primary p-2"
      onPress={onPress}
      style={{ width: NARROW_CONNECT_BUTTON_WIDTH }}
    >
      <Text className="text-primary" variant="label">
        {inboxStrings.connectLabel}
      </Text>
    </Pressable>
  );
}
