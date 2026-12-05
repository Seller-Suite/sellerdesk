import { Text } from '@repo/ui';
import { View } from 'react-native';

import { AuthArtwork } from '../authArtwork';
import { AUTH_HEADING_CLASSES } from '../authFormShell/constants';

import type { SignUpIntroContent } from './types';

export type SignUpIntroPanelProps = {
  content: SignUpIntroContent;
};

// Desktop intro for sign-up: the message at the top, the inbox screenshot in the middle and the benefit line at the foot.
export function SignUpIntroPanel({ content }: SignUpIntroPanelProps) {
  return (
    <View
      className="w-full flex-1 justify-between gap-6 rounded-lg bg-accent p-8 xl:px-12"
      testID="sign-up-intro"
    >
      <View className="gap-4">
        <Text className="text-primary" variant="caption">
          {content.eyebrow}
        </Text>
        <Text accessibilityRole="header" className={AUTH_HEADING_CLASSES} variant="display">
          {content.heading}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {content.body}
        </Text>
      </View>
      <View className="w-full rounded-md bg-card p-2">
        <View className="w-full aspect-[488/275] overflow-hidden rounded-sm">
          <AuthArtwork artwork="signUpInboxPreview" />
        </View>
      </View>
      <View className="gap-2">
        <Text className="text-foreground" variant="title">
          {content.benefit.title}
        </Text>
        <Text className="text-muted-foreground" variant="bodyCompact">
          {content.benefit.body}
        </Text>
      </View>
    </View>
  );
}
