import { View } from 'react-native';

import type { ThemeColorToken } from '../themeColor';
import { useThemeColor } from '../themeColor';

import { ICON_BY_NAME, ICON_SIZE_CLASSES } from './constants';
import type { IconSize, IconSource } from './types';

export type IconProps = {
  accessibilityLabel?: string;
  color?: ThemeColorToken;
  icon: IconSource;
  size?: IconSize;
};

// Renders an icon in a theme colour; without accessibilityLabel it is decorative and hidden from assistive technology.
export function Icon({ accessibilityLabel, color = 'text', icon, size = 20 }: IconProps) {
  const Glyph = typeof icon === 'string' ? ICON_BY_NAME[icon] : icon;
  const colorValue = useThemeColor(color);
  const isLabelled = accessibilityLabel !== undefined;

  return (
    <View
      accessibilityElementsHidden={!isLabelled}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={isLabelled ? 'image' : undefined}
      accessible={isLabelled}
      className={ICON_SIZE_CLASSES[size]}
      importantForAccessibility={isLabelled ? 'yes' : 'no-hide-descendants'}
    >
      <Glyph color={colorValue} size={size} />
    </View>
  );
}
