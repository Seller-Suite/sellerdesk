import { Box } from '../box';
import { Icon } from '../icon';
import { IconButton } from '../iconButton';
import { TextInput, type TextInputProps } from '../textInput';
import { joinClassNames } from '../utils';

import {
  SEARCH_INPUT_CLEAR_CLASSES,
  SEARCH_INPUT_DEFAULT_CLEAR_LABEL,
  SEARCH_INPUT_FIELD_CLASSES,
  SEARCH_INPUT_FIELD_WITH_CLEAR_CLASSES,
  SEARCH_INPUT_ICON_CLASSES,
} from './constants';

export type SearchInputProps = Omit<
  TextInputProps,
  'accessibilityLabel' | 'clearButtonMode' | 'onChangeText' | 'returnKeyType' | 'value' | 'variant'
> & {
  accessibilityLabel: string;
  clearAccessibilityLabel?: string;
  onChangeText: (text: string) => void;
  /** Called after the field is emptied by the clear button, so the caller can reset dependent state. */
  onClear?: () => void;
  value: string;
};

// Renders a search field with a leading search icon and a labelled clear button shown while the field has text and is editable.
// The field's own clear control is turned off so only one clear button appears on iOS.
export function SearchInput({
  accessibilityLabel,
  className,
  clearAccessibilityLabel = SEARCH_INPUT_DEFAULT_CLEAR_LABEL,
  editable,
  onChangeText,
  onClear,
  value,
  ...props
}: SearchInputProps) {
  const hasText = value.length > 0;
  const showsClearButton = hasText && editable !== false;

  // Empties the field through onChangeText, then notifies the caller.
  function handleClear() {
    onChangeText('');
    onClear?.();
  }

  return (
    <Box accessibilityRole="search" className="flex-row items-center">
      <Box className={SEARCH_INPUT_ICON_CLASSES} pointerEvents="none">
        <Icon color="mutedForeground" icon="search" size={20} />
      </Box>
      <TextInput
        accessibilityLabel={accessibilityLabel}
        className={joinClassNames(
          SEARCH_INPUT_FIELD_CLASSES,
          showsClearButton && SEARCH_INPUT_FIELD_WITH_CLEAR_CLASSES,
          className
        )}
        clearButtonMode="never"
        editable={editable}
        onChangeText={onChangeText}
        returnKeyType="search"
        value={value}
        {...props}
      />
      {showsClearButton ? (
        <IconButton
          accessibilityLabel={clearAccessibilityLabel}
          className={SEARCH_INPUT_CLEAR_CLASSES}
          onPress={handleClear}
          size="sm"
        >
          <Icon color="mutedForeground" icon="close" size={16} />
        </IconButton>
      ) : null}
    </Box>
  );
}
