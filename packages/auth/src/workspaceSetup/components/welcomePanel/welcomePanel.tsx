import { Text } from '@repo/ui';
import { Image, View } from 'react-native';

import storefrontIllustration from '../../../../assets/workspaceSetupStorefront.png';
import { ILLUSTRATION_FILL_STYLE, WORKSPACE_SETUP_COPY } from '../../constants';

export type WelcomePanelProps = {
  /** Wide layouts show the full welcome text and a large illustration; narrow ones show a compact banner. */
  isWide: boolean;
};

// Shows the storefront in a wide artwork frame on desktop and a compact banner on narrow screens.
export function WelcomePanel({ isWide }: WelcomePanelProps) {
  if (isWide) {
    return (
      <View
        className="w-full flex-1 items-center gap-6 rounded-md bg-accent p-8 xl:px-12"
        testID="workspace-setup-welcome"
      >
        <View className="w-full gap-4">
          <Text accessibilityRole="header" variant="display">
            {WORKSPACE_SETUP_COPY.welcomeHeading}
          </Text>
          <Text className="text-muted-foreground" variant="body">
            {WORKSPACE_SETUP_COPY.welcomeBody}
          </Text>
        </View>
        <View className="w-full grow justify-center">
          <View className="aspect-[488/275] w-full">
            <Image
              accessibilityLabel={WORKSPACE_SETUP_COPY.illustrationLabel}
              resizeMode="contain"
              source={storefrontIllustration}
              style={ILLUSTRATION_FILL_STYLE}
            />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View
      className="w-full flex-row items-center gap-6 rounded-md bg-accent p-4"
      testID="workspace-setup-welcome"
    >
      <Text accessibilityRole="header" className="flex-1" variant="heading">
        {WORKSPACE_SETUP_COPY.welcomeHeading}
      </Text>
      <View className="aspect-[648/415] w-[142px]">
        <Image
          accessibilityLabel={WORKSPACE_SETUP_COPY.illustrationLabel}
          resizeMode="contain"
          source={storefrontIllustration}
          style={ILLUSTRATION_FILL_STYLE}
        />
      </View>
    </View>
  );
}
