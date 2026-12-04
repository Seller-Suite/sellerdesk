import { View } from 'react-native';

import { AuthArtwork } from '../authArtwork';

import {
  ARTWORK_CAPTION_BAR_CLASSES,
  ARTWORK_DOT_CLASSES,
  ARTWORK_FRAME_CLASSES,
  ARTWORK_INBOX_ROWS,
} from './constants';
import type { IntroArtworkVariant } from './types';

export type IntroArtworkProps = {
  variant: IntroArtworkVariant;
};

// Picks the exported inbox screenshot for the preview variants, otherwise the composed placeholder; placeholders are hidden from assistive technology.
export function IntroArtwork({ variant }: IntroArtworkProps) {
  if (variant === 'inboxSearchPreview' || variant === 'smarterFilteringPreview') {
    return <ExportedPreviewArtwork artwork={variant} />;
  }

  return variant === 'chatToOrder' ? <ChatToOrderArtwork /> : <InboxPreviewArtwork />;
}

// Exported inbox screenshot inside the 504 by 291 preview frame: the image is 275px tall with 8px padding around it, clipped to the 8px radius.
function ExportedPreviewArtwork({
  artwork,
}: {
  artwork: 'inboxSearchPreview' | 'smarterFilteringPreview';
}) {
  return (
    <View className={ARTWORK_FRAME_CLASSES}>
      <View className="h-[275px] w-full overflow-hidden rounded-sm">
        <AuthArtwork artwork={artwork} />
      </View>
    </View>
  );
}

// Composed inbox preview: window dots above a few conversation rows.
function InboxPreviewArtwork() {
  return (
    <View
      accessibilityElementsHidden
      className={ARTWORK_FRAME_CLASSES}
      importantForAccessibility="no-hide-descendants"
    >
      <View className="flex-row gap-2">
        <View className={ARTWORK_DOT_CLASSES} />
        <View className={ARTWORK_DOT_CLASSES} />
        <View className={ARTWORK_DOT_CLASSES} />
      </View>
      {ARTWORK_INBOX_ROWS.map((row, index) => (
        <View className="flex-row items-center gap-3" key={index}>
          <View className="size-8 rounded-full bg-surface-selected" />
          <View className="flex-1 gap-2">
            <View className={row.titleClass} />
            <View className={ARTWORK_CAPTION_BAR_CLASSES} />
          </View>
        </View>
      ))}
    </View>
  );
}

// Composed chat-to-order placeholder: two chat bubbles and an order card.
function ChatToOrderArtwork() {
  return (
    <View
      accessibilityElementsHidden
      className={ARTWORK_FRAME_CLASSES}
      importantForAccessibility="no-hide-descendants"
    >
      <View className="h-12 w-3/5 rounded-md bg-surface-muted" />
      <View className="h-10 w-1/2 self-end rounded-md bg-primary" />
      <View className="flex-row items-center gap-3 rounded-md bg-surface-selected p-3">
        <View className="size-12 rounded-sm bg-surface-muted" />
        <View className="flex-1 gap-2">
          <View className="h-3 w-2/3 rounded-full bg-primary" />
          <View className={ARTWORK_CAPTION_BAR_CLASSES} />
        </View>
      </View>
    </View>
  );
}
