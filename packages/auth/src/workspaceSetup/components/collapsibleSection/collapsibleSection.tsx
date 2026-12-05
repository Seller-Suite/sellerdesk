import { Icon, Pressable, Text } from '@repo/ui';
import type { ReactNode } from 'react';
import { View } from 'react-native';

export type CollapsibleSectionProps = {
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
  testID?: string;
};

// Bordered section whose header toggles its content, as the "Additional details (optional)" row in Figma.
export function CollapsibleSection({
  children,
  isOpen,
  onToggle,
  testID,
  title,
}: CollapsibleSectionProps) {
  return (
    <View className="w-full rounded-sm border border-border bg-card" testID={testID}>
      <Pressable
        accessibilityLabel={title}
        accessibilityState={{ expanded: isOpen }}
        className="min-h-11 w-full flex-row items-center gap-2 rounded-sm p-4 hover:bg-muted focus:bg-muted"
        onPress={onToggle}
      >
        <Text className="flex-1" variant="label">
          {title}
        </Text>
        <Icon color="foreground" icon={isOpen ? 'chevronUp' : 'chevronDown'} size={20} />
      </Pressable>
      {isOpen ? <View className="gap-4 px-4 pb-4">{children}</View> : null}
    </View>
  );
}
