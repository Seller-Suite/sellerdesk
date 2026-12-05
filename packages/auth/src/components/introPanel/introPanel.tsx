import { Text } from '@repo/ui';
import { View } from 'react-native';

import { AuthArtwork } from '../authArtwork';
import { AUTH_HEADING_CLASSES } from '../authFormShell/constants';

import { IntroArtwork } from './introArtwork';
import type { IntroCopyContent, IntroPanelContent } from './types';

export type IntroPanelProps = {
  content: IntroPanelContent;
  /** Spreads the copy panel's sections over the full column height (copyPanel geometry) instead of a fixed 32px gap. */
  fillHeight?: boolean;
  stretchImage?: boolean;
};

// Desktop intro beside the form: one exported image when the content is an image (filling the column under fillHeight), otherwise the composed copy panel.
export function IntroPanel({ content, fillHeight = false, stretchImage = false }: IntroPanelProps) {
  if ('image' in content) {
    return (
      <View
        className={
          fillHeight
            ? 'w-full flex-1 overflow-hidden rounded-l-lg'
            : 'w-full aspect-[1385/1136] overflow-hidden rounded-l-lg'
        }
      >
        <AuthArtwork
          artwork={content.image}
          label={content.label}
          resizeMode={stretchImage ? 'stretch' : 'cover'}
        />
      </View>
    );
  }

  return <IntroCopyPanel content={content} fillHeight={fillHeight} />;
}

// Composed intro: eyebrow, heading, body, artwork and one benefit line; fillHeight spaces the three sections across the column.
function IntroCopyPanel({
  content,
  fillHeight,
}: {
  content: IntroCopyContent;
  fillHeight: boolean;
}) {
  return (
    <View
      className={
        fillHeight
          ? 'w-full flex-1 justify-between rounded-lg bg-accent p-12'
          : 'w-full flex-1 gap-8 rounded-lg bg-accent p-12'
      }
    >
      <View className="gap-4">
        {content.eyebrow ? (
          <Text className="text-primary" variant="caption">
            {content.eyebrow}
          </Text>
        ) : null}
        <Text accessibilityRole="header" className={AUTH_HEADING_CLASSES} variant="display">
          {content.heading}
        </Text>
        {content.body ? (
          <Text className="text-muted-foreground" variant="body">
            {content.body}
          </Text>
        ) : null}
      </View>
      <IntroArtwork variant={content.artwork} />
      {content.benefit ? (
        <View className="gap-2">
          <Text className="text-foreground" variant="title">
            {content.benefit.title}
          </Text>
          <Text className="text-muted-foreground" variant="bodyCompact">
            {content.benefit.body}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
