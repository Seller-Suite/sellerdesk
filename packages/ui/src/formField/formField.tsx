import type { PropsWithChildren, ReactNode } from 'react';
import { useId } from 'react';
import { View } from 'react-native';

import { Text } from '../text';

import { FormFieldContext } from './formFieldContext';

export type FormFieldProps = PropsWithChildren<{
  error?: string;
  /** Error text size: responsive (14/20, then 12/16 from lg) by default, or body to keep 14/20 at every width. */
  errorSize?: 'responsive' | 'body';
  hint?: string;
  label: string;
  /** Marks the field as required with a red asterisk after the label; the asterisk is hidden from assistive technology. */
  required?: boolean;
  /** Label size: labelLarge (16/19 native) by default, or label (14/19) for the Figma recovery frames. */
  labelVariant?: 'labelLarge' | 'label';
  /** Optional control drawn on the label row, right of the label (for example a Show toggle). */
  labelAccessory?: ReactNode;
}>;

// Groups a visible label, an input and an error or hint, linking the label to the input via context.
// An optional labelAccessory sits on the same row as the label; without one the markup is unchanged.
export function FormField({
  children,
  error,
  errorSize = 'responsive',
  hint,
  label,
  labelAccessory,
  labelVariant = 'labelLarge',
  required = false,
}: FormFieldProps) {
  const labelId = useId();
  const labelText = (
    <Text
      className={labelAccessory ? 'flex-1 lg:text-label' : 'lg:text-label'}
      nativeID={labelId}
      variant={labelVariant}
    >
      {label}
      {required ? (
        <Text aria-hidden className="text-destructive" variant={labelVariant}>
          {' *'}
        </Text>
      ) : null}
    </Text>
  );

  return (
    <FormFieldContext.Provider value={{ label, labelId, error, hint, required }}>
      <View className="gap-2">
        {labelAccessory ? (
          <View className="w-full flex-row items-start gap-2">
            {labelText}
            {labelAccessory}
          </View>
        ) : (
          labelText
        )}
        {children}
        {error ? (
          <Text
            accessibilityRole="alert"
            className={
              errorSize === 'body' ? 'text-destructive' : 'text-destructive lg:text-caption'
            }
            selectable
            variant="bodyCompact"
          >
            {error}
          </Text>
        ) : hint ? (
          <Text className="text-muted-foreground lg:text-caption" selectable variant="bodyCompact">
            {hint}
          </Text>
        ) : null}
      </View>
    </FormFieldContext.Provider>
  );
}
