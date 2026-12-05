import { View } from 'react-native';

import { Text } from '../text';

// Centers a generic loading status in the space supplied by the parent layout.
export function LoadingScreen() {
  return (
    <View
      accessible
      accessibilityLabel="Loading. Please wait a moment."
      accessibilityRole="progressbar"
      className="flex-1 items-center justify-center gap-6 px-4 py-6"
    >
      <View
        aria-hidden
        className="size-12 rounded-full border-4 border-accent border-t-primary motion-safe:animate-spin"
      />
      <View className="items-center gap-2">
        <Text className="text-center" variant="heading">
          Loading…
        </Text>
        <Text className="text-center text-muted-foreground" variant="body">
          Please wait a moment.
        </Text>
      </View>
    </View>
  );
}
