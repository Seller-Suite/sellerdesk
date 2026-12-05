import { Text } from '@repo/ui';
import { Image, View } from 'react-native';

import storefrontIllustration from '../../../../assets/workspaceSetupStorefront.png';
import { ILLUSTRATION_FILL_STYLE, WORKSPACE_SETUP_COPY } from '../../constants';

export type WelcomePanelProps = {
  /** Wide layouts show the full welcome text and a large illustration; narrow ones show a compact banner. */
  isWide: boolean;
};

// Lavender welcome card beside (or above) the form: a greeting and the storefront illustration.
export function WelcomePanel({ isWide }: WelcomePanelProps) {
  if (isWide) {
    return (
      <View
        className="min-h-[700px] w-full items-center justify-center gap-6 rounded-md bg-accent p-8"
        testID="workspace-setup-welcome"
      >
        <View className="w-full gap-6">
          <Text accessibilityRole="header" variant="display">
            {WORKSPACE_SETUP_COPY.welcomeHeading}
          </Text>
          <Text className="text-muted-foreground" variant="body">
            {WORKSPACE_SETUP_COPY.welcomeBody}
          </Text>
        </View>
        <View className="aspect-[648/415] w-full max-w-[536px]">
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
