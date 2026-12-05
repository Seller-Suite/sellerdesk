import { createCheckbox } from '@gluestack-ui/core/checkbox/creator';
import { UIIcon } from '@gluestack-ui/core/icon/creator';
import type { ReactNode } from 'react';
import {
  Platform,
  Pressable as NativePressable,
  type PressableProps,
  type ViewProps,
} from 'react-native';

import { Box, type BoxProps } from '../box';
import { Icon } from '../icon';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import { CHECKBOX_HIT_SLOP, CHECKBOX_ROW_CLASSES } from './constants';

type CheckboxRootProps = ViewProps &
  Pick<PressableProps, 'disabled' | 'hitSlop' | 'onPress'> & {
    ref?: BoxProps['ref'];
  };

// Gluestack owns the hidden web input, so its web wrapper is a label rather than a second press target.
function CheckboxRoot({ disabled, hitSlop, onPress, ...props }: CheckboxRootProps) {
  return Platform.OS === 'web' ? (
    <Box {...props} />
  ) : (
    <NativePressable disabled={disabled} hitSlop={hitSlop} onPress={onPress} {...props} />
  );
}

const GluestackCheckbox = createCheckbox({
  Root: CheckboxRoot,
  Group: Box,
  Icon: UIIcon,
  Label: Text,
  Indicator: Box,
});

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
    ? 'bg-primary border-primary'
    : invalid
      ? 'bg-card border-destructive'
      : 'bg-card border-input';

  const toggleProps = {
    isChecked: checked,
    isDisabled: disabled,
    isInvalid: invalid,
    hitSlop: CHECKBOX_HIT_SLOP,
    onChange: onCheckedChange,
  };
  const box = (
    <GluestackCheckbox.Indicator
      className={joinClassNames(
        'size-5 items-center justify-center rounded-sm border',
        boxStateClasses
      )}
    >
      {checked ? <Icon color="primaryForeground" icon="check" size={16} /> : null}
    </GluestackCheckbox.Indicator>
  );

  // A string label names the control unless an explicit accessibilityLabel is given.
  if (typeof label === 'string') {
    return (
      <GluestackCheckbox
        {...toggleProps}
        accessibilityLabel={accessibilityLabel ?? label}
        aria-label={accessibilityLabel ?? label}
        value={accessibilityLabel ?? label}
        className={joinClassNames(
          'active:opacity-80 disabled:opacity-50',
          CHECKBOX_ROW_CLASSES,
          className
        )}
      >
        {box}
        <Box className="flex-1">
          <GluestackCheckbox.Label variant="bodyCompact">{label}</GluestackCheckbox.Label>
        </Box>
      </GluestackCheckbox>
    );
  }

  // A node or missing label is never a name, so the required accessibilityLabel names the box toggle.
  return (
    <Box className={joinClassNames(CHECKBOX_ROW_CLASSES, className)}>
      <GluestackCheckbox
        {...toggleProps}
        accessibilityLabel={accessibilityLabel}
        aria-label={accessibilityLabel}
        value={accessibilityLabel ?? ''}
        className="active:opacity-80 disabled:opacity-50 min-h-12 min-w-12 items-start"
        hitSlop={0}
      >
        {box}
      </GluestackCheckbox>
      {label ? <Box className="flex-1">{label}</Box> : null}
    </Box>
  );
}
