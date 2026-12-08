import { createAvatar } from '@gluestack-ui/core/avatar/creator';
import type { ComponentPropsWithRef, ComponentType } from 'react';
import { Image, View } from 'react-native';

import type { BoxProps } from '../box';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  AVATAR_FALLBACK_CLASSES,
  AVATAR_INITIALS_CLASSES,
  AVATAR_INITIALS_VARIANT,
  AVATAR_SIZE_CLASSES,
} from './constants';
import type { AvatarSize } from './types';

export type { AvatarSize } from './types';

// Gluestack avatar parts: the root and image are plain views, and the fallback text derives the initials from the name.
const createdAvatar = createAvatar({
  Root: View,
  Badge: View,
  Group: View,
  Image,
  FallbackText: Text,
});

// The creator publishes its ref type as the props object, so the root is re-typed to a View ref, as Button does.
const GluestackAvatar = createdAvatar as ComponentType<ComponentPropsWithRef<typeof View>> &
  Pick<typeof createdAvatar, 'FallbackText' | 'Image'>;

// Avatar props; there is deliberately no presence or online prop, because SellerDesk shows no fake presence (AGENTS §7).
export type AvatarProps = Omit<BoxProps, 'children'> & {
  imageUrl?: string;
  name: string;
  size?: AvatarSize;
};

// Renders a circular avatar with the image when imageUrl loads, otherwise the initials of name; the name is the accessible label by default.
export function Avatar({
  accessibilityLabel,
  className,
  imageUrl,
  name,
  size = 'md',
  ...props
}: AvatarProps) {
  return (
    <GluestackAvatar
      accessibilityLabel={accessibilityLabel ?? name}
      accessibilityRole="image"
      accessible
      className={joinClassNames(
        'items-center justify-center overflow-hidden rounded-full',
        AVATAR_FALLBACK_CLASSES,
        AVATAR_SIZE_CLASSES[size],
        className
      )}
      {...props}
    >
      <GluestackAvatar.FallbackText
        className={AVATAR_INITIALS_CLASSES}
        variant={AVATAR_INITIALS_VARIANT[size]}
      >
        {name}
      </GluestackAvatar.FallbackText>
      {imageUrl ? (
        <GluestackAvatar.Image
          className="absolute inset-0"
          key={imageUrl}
          resizeMode="cover"
          source={{ uri: imageUrl }}
        />
      ) : null}
    </GluestackAvatar>
  );
}
