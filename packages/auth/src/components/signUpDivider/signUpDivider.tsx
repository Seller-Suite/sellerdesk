import { Text } from '@repo/ui';
import { View } from 'react-native';

export type SignUpDividerProps = {
  label: string;
};

// Hairline divider with a centred label, sized for the sign-up frames: 23px tall with 16px around the 16/23 label.
export function SignUpDivider({ label }: SignUpDividerProps) {
  return (
    <View className="h-[23px] w-full flex-row items-center gap-4">
      <View className="h-px flex-1 bg-border" />
      <Text className="text-muted-foreground" variant="body">
        {label}
      </Text>
      <View className="h-px flex-1 bg-border" />
    </View>
  );
}
