import { useState } from 'react';
import { View, type ViewProps } from 'react-native';

import { joinClassNames } from '../utils';

import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { TextInput, type TextInputProps } from '../textInput';

import {
  PASSWORD_HIDE_LABEL,
  PASSWORD_SHOW_LABEL,
  PASSWORD_TOGGLE_HIT_SLOP,
  PASSWORD_TOGGLE_RESERVED_WIDTH,
} from './constants';
import type { PasswordToggleMode } from './types';

export type { PasswordToggleMode } from './types';

export type PasswordInputProps = Omit<TextInputProps, 'secureTextEntry' | 'style'> & {
  style?: ViewProps['style'];
  inputClassName?: string;
  inputStyle?: TextInputProps['style'];
  toggleMode?: PasswordToggleMode;
  /** Controlled visibility: when given, the parent decides whether the password is shown (for example with toggleMode none). */
  isPasswordVisible?: boolean;
  /** Called with the next visibility when the in-field toggle is pressed. */
  onPasswordVisibilityChange?: (isVisible: boolean) => void;
};

// Renders a password field with a show/hide toggle; visibility is internal unless isPasswordVisible is passed.
export function PasswordInput({
  className,
  inputClassName,
  inputStyle,
  isPasswordVisible: isPasswordVisibleProp,
  onPasswordVisibilityChange,
  style,
  toggleMode = 'icon',
  ...props
}: PasswordInputProps) {
  const [isUncontrolledVisible, setIsUncontrolledVisible] = useState(false);
  const isPasswordVisible = isPasswordVisibleProp ?? isUncontrolledVisible;
  const toggleLabel = isPasswordVisible ? PASSWORD_HIDE_LABEL : PASSWORD_SHOW_LABEL;
  // Reserves space on the right so typed characters never run under an in-field toggle; with no in-field toggle nothing is reserved.
  const reservedPadding =
    toggleMode === 'none'
      ? undefined
      : { paddingRight: PASSWORD_TOGGLE_RESERVED_WIDTH[toggleMode] };

  // Flips between shown and hidden password text and tells a controlling parent the next value.
  function handleToggleVisibility() {
    const nextVisible = !isPasswordVisible;
    setIsUncontrolledVisible(nextVisible);
    onPasswordVisibilityChange?.(nextVisible);
  }

  return (
    <View className={joinClassNames('relative', className)} style={style}>
      <TextInput
        {...props}
        className={joinClassNames('w-full grow', inputClassName)}
        secureTextEntry={!isPasswordVisible}
        style={[reservedPadding, inputStyle]}
      />
      {toggleMode === 'none' ? null : (
        <Pressable
          accessibilityLabel={toggleLabel}
          className={
            toggleMode === 'icon'
              ? 'absolute inset-y-0 right-3 w-6 items-center justify-center lg:right-4'
              : 'absolute inset-y-0 right-0 items-center justify-center px-3'
          }
          hitSlop={toggleMode === 'icon' ? PASSWORD_TOGGLE_HIT_SLOP : undefined}
          onPress={handleToggleVisibility}
        >
          {toggleMode === 'icon' ? (
            <Icon color="mutedForeground" icon={isPasswordVisible ? 'eyeOff' : 'eye'} size={20} />
          ) : (
            <Text className="text-primary" variant="label">
              {isPasswordVisible ? 'Hide' : 'Show'}
            </Text>
          )}
        </Pressable>
      )}
    </View>
  );
}
