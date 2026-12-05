import { FormField, Icon, Pressable, Text } from '@repo/ui';
import { Platform, View, type PointerEvent } from 'react-native';

import type { SelectOption } from '../../types';

import { SelectPanel, type SelectPanelProps } from './selectPanel';

export type SelectFieldProps = Pick<
  SelectPanelProps,
  'customOptionLabel' | 'noMatchesLabel' | 'options' | 'searchMaxLength' | 'searchPlaceholder'
> & {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** Whether the list is open; the parent owns it so only one list is open at a time. */
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  error?: string;
  placeholder: string;
  disabled?: boolean;
  required?: boolean;
  testID?: string;
};

// Searchable select built from the shared primitives: a trigger shows the choice and opens a list below it.
// The list is part of the page flow, so it works the same on web and native without a portal.
export function SelectField({
  customOptionLabel,
  disabled = false,
  error,
  isOpen,
  label,
  noMatchesLabel,
  onBlur,
  onChange,
  onOpenChange,
  options,
  placeholder,
  required,
  searchMaxLength,
  searchPlaceholder,
  testID,
  value,
}: SelectFieldProps) {
  const selected: SelectOption | undefined = options.find((option) => option.value === value);
  const displayLabel = selected?.label ?? value;

  // Keeps presses inside this select from dismissing it through the surrounding form.
  function keepPressInsideSelect(event: PointerEvent) {
    event.stopPropagation();
  }

  // Closes the list and tells the form the field was visited.
  function closeList() {
    onOpenChange(false);
    onBlur?.();
  }

  // Stores the chosen value and closes the list.
  function chooseValue(nextValue: string) {
    onChange(nextValue);
    closeList();
  }

  return (
    <FormField error={error} label={label} labelVariant="label" required={required}>
      <View className="gap-2" onPointerDown={keepPressInsideSelect}>
        <Pressable
          {...{ 'aria-required': required }}
          accessibilityHint={
            Platform.OS !== 'web' && required
              ? ['Required.', error].filter(Boolean).join(' ')
              : error
          }
          accessibilityLabel={label}
          accessibilityRole="combobox"
          accessibilityState={{ disabled, expanded: isOpen }}
          accessibilityValue={{ text: displayLabel || placeholder }}
          className={`min-h-12 w-full flex-row items-center gap-2 rounded-sm border bg-card px-4 py-2 hover:bg-muted ${error ? 'border-destructive' : 'border-input focus:border-ring'}`}
          disabled={disabled}
          onPress={() => (isOpen ? closeList() : onOpenChange(true))}
          testID={testID}
        >
          {selected?.leading ? <Text variant="bodyCompact">{selected.leading}</Text> : null}
          <Text
            className={`flex-1 lg:text-body ${displayLabel ? 'text-foreground' : 'text-muted-foreground'}`}
            variant="bodyCompact"
          >
            {displayLabel || placeholder}
          </Text>
          <Icon color="foreground" icon={isOpen ? 'chevronUp' : 'chevronDown'} size={20} />
        </Pressable>
        {isOpen ? (
          <SelectPanel
            customOptionLabel={customOptionLabel}
            noMatchesLabel={noMatchesLabel}
            onClose={closeList}
            onSelect={chooseValue}
            options={options}
            searchMaxLength={searchMaxLength}
            searchPlaceholder={searchPlaceholder}
            value={value}
          />
        ) : null}
      </View>
    </FormField>
  );
}
