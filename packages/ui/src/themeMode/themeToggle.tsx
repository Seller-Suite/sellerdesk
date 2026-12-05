import { View } from 'react-native';

import { Icon } from '../icon';
import { Pressable } from '../pressable';

import { THEME_TOGGLE_HIT_SLOP, THEME_TOGGLE_ICONS, THEME_TOGGLE_LABELS } from './constants';
import { useThemeMode } from './useThemeMode';

// Light/dark switch: shows the sun or the moon for the current mode and switches to the other mode when pressed.
// It has no ring, as in the Figma header; the 48 by 44 target keeps the touch area at the design size.
export function ThemeToggle() {
  const { mode, toggleMode } = useThemeMode();

  return (
    <View className="h-11 w-12 items-center justify-center">
      <Pressable
        accessibilityLabel={THEME_TOGGLE_LABELS[mode]}
        className="size-10 items-center justify-center"
        hitSlop={THEME_TOGGLE_HIT_SLOP}
        onPress={toggleMode}
        testID="theme-toggle"
      >
        <Icon color="foreground" icon={THEME_TOGGLE_ICONS[mode]} size={20} />
      </Pressable>
    </View>
  );
}
