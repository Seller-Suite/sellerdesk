import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon } from '../icon';
import { Pressable, type PressableProps } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  CHECKBOX_BOX_BASE_CLASSES,
  CHECKBOX_CHECKED_CLASSES,
  CHECKBOX_HIT_SLOP,
  CHECKBOX_INVALID_CLASSES,
  CHECKBOX_ROW_CLASSES,
  CHECKBOX_TOGGLE_CLASSES,
  CHECKBOX_UNCHECKED_CLASSES,
} from './constants';

type CheckboxBaseProps = {
  checked: boolean;
  className?: string;
  disabled?: boolean;
  invalid?: boolean;
  onCheckedChange: (checked: boolean) => void;
};

// A string label is part of the toggle, so the whole row is pressable and the label names the control.
type CheckboxStringLabelProps = {
  accessibilityLabel?: string;
  label: string;
};

// A node label (for example one holding inline TextLinks) stays outside the toggle, and a checkbox
// without a string label has no text to name it, so accessibilityLabel is required in both cases.
type CheckboxNamedProps = {
  accessibilityLabel: string;
  label?: Exclude<ReactNode, string>;
};

export type CheckboxProps = CheckboxBaseProps & (CheckboxStringLabelProps | CheckboxNamedProps);

// Renders a controlled checkbox; a string label is part of the pressable row.
// A node label sits beside the box toggle so any inline links stay independently tappable.
export function Checkbox({
  accessibilityLabel,
  checked,
  className,
  disabled = false,
  invalid = false,
  label,
  onCheckedChange,
}: CheckboxProps) {
  const boxStateClasses = checked
    ? CHECKBOX_CHECKED_CLASSES
    : invalid
      ? CHECKBOX_INVALID_CLASSES
      : CHECKBOX_UNCHECKED_CLASSES;

  // Flips the checked value and reports it; the parent owns the state.
  function handleToggle() {
    onCheckedChange(!checked);
  }

  // Shared role, state and press behaviour for the toggle; each layout supplies its own accessible name.
  const toggleProps: PressableProps = {
    accessibilityRole: 'checkbox',
    accessibilityState: { checked, disabled },
    disabled,
    hitSlop: CHECKBOX_HIT_SLOP,
    onPress: handleToggle,
  };
  const box = (
    <View className={joinClassNames(CHECKBOX_BOX_BASE_CLASSES, boxStateClasses)}>
      {checked ? <Icon color="onPrimary" icon="check" size={16} /> : null}
    </View>
  );

  // A string label names the control unless an explicit accessibilityLabel is given.
  if (typeof label === 'string') {
    return (
      <Pressable
        {...toggleProps}
        accessibilityLabel={accessibilityLabel ?? label}
        className={joinClassNames(CHECKBOX_ROW_CLASSES, className)}
      >
        {box}
        <View className="flex-1">
          <Text variant="bodyCompact">{label}</Text>
        </View>
      </Pressable>
    );
  }

  // A node or missing label is never a name, so the required accessibilityLabel names the box toggle.
  return (
    <View className={joinClassNames(CHECKBOX_ROW_CLASSES, className)}>
      <Pressable
        {...toggleProps}
        accessibilityLabel={accessibilityLabel}
        className={CHECKBOX_TOGGLE_CLASSES}
        hitSlop={0}
      >
        {box}
      </Pressable>
      {label ? <View className="flex-1">{label}</View> : null}
    </View>
  );
}
