import { useResolvedThemeMode } from '@repo/ui';
import { Image, StyleSheet } from 'react-native';

import { AUTH_ARTWORK_SOURCES } from './constants';
import type { AuthArtworkKey } from './types';

export type AuthArtworkProps = {
  artwork: AuthArtworkKey;
  /** Visible copy baked into the raster; omit for purely decorative artwork. */
  label?: string;
  resizeMode?: 'stretch' | 'cover';
};

// Fills the clipped parent frame. An Image otherwise takes its intrinsic size, and a className does not size it on native.
const artworkStyles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
});

// Shows the current theme's artwork, with the requested fit inside its frame.
// With a label the image is announced with the copy it contains (alt text on web); without one it is decorative and hidden from assistive technology.
export function AuthArtwork({ artwork, label, resizeMode = 'cover' }: AuthArtworkProps) {
  const mode = useResolvedThemeMode();

  return (
    <Image
      accessibilityLabel={label}
      accessibilityRole={label ? 'image' : undefined}
      accessible={label !== undefined}
      resizeMode={resizeMode}
      source={AUTH_ARTWORK_SOURCES[artwork][mode]}
      style={artworkStyles.fill}
    />
  );
}
