import { useState } from 'react';
import { View } from 'react-native';

import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { TextInput, type TextInputProps } from '../textInput';

import {
  PASSWORD_HIDE_LABEL,
  PASSWORD_SHOW_LABEL,
  PASSWORD_TOGGLE_CLASSES,
  PASSWORD_TOGGLE_RESERVED_WIDTH,
} from './constants';
import type { PasswordToggleMode } from './types';

export type { PasswordToggleMode } from './types';

export type PasswordInputProps = Omit<TextInputProps, 'secureTextEntry'> & {
  toggleMode?: PasswordToggleMode;
};

// Renders a password field with a show/hide toggle; the component owns the secureTextEntry state.
export function PasswordInput({
  className,
  style,
  toggleMode = 'icon',
  ...props
}: PasswordInputProps) {
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const toggleLabel = isPasswordVisible ? PASSWORD_HIDE_LABEL : PASSWORD_SHOW_LABEL;
  // Reserves space on the right so typed characters never run under the toggle.
  const reservedPadding = { paddingRight: PASSWORD_TOGGLE_RESERVED_WIDTH[toggleMode] };

  // Flips between shown and hidden password text.
  function handleToggleVisibility() {
    setIsPasswordVisible((isVisible) => !isVisible);
  }

  return (
    <View>
      <TextInput
        {...props}
        className={className}
        secureTextEntry={!isPasswordVisible}
        style={[reservedPadding, style]}
      />
      <Pressable
        accessibilityLabel={toggleLabel}
        className={PASSWORD_TOGGLE_CLASSES}
        onPress={handleToggleVisibility}
      >
        {toggleMode === 'icon' ? (
          <Icon color="mutedText" icon={isPasswordVisible ? 'eyeOff' : 'eye'} size={20} />
        ) : (
          <Text className="text-primary" variant="label">
            {isPasswordVisible ? 'Hide' : 'Show'}
          </Text>
        )}
      </Pressable>
    </View>
  );
}
