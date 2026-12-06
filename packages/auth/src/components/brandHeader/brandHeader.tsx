import { Icon, Text, ThemeToggle } from '@repo/ui';
import { View } from 'react-native';

import { BRAND_MARK_STROKE_WIDTH } from './constants';

// SellerDesk lockup: the shopping-bag mark in a primary tile followed by the product name; the mark uses the on-primary colour.
export function Wordmark() {
  return (
    <View className="flex-row items-center gap-2">
      <View className="size-9 items-center justify-center rounded-sm bg-primary">
        <Icon
          color="primaryForeground"
          icon="shoppingBag"
          size={24}
          strokeWidth={BRAND_MARK_STROKE_WIDTH}
        />
      </View>
      <Text className="text-foreground" variant="heading">
        SellerDesk
      </Text>
    </View>
  );
}

// Top row shared by every auth screen: the lockup on the left and the light/dark toggle on the right.
// Rendered once by the (auth) route layout, so individual screens never draw their own header.
export function BrandHeader() {
  return (
    <View
      className="w-full flex-row items-center justify-between px-4 py-4 lg:px-8 lg:pb-0 lg:pt-8"
      testID="auth-brand-header"
    >
      <Wordmark />
      <View className="h-11 items-center justify-center">
        <ThemeToggle />
      </View>
    </View>
  );
}
