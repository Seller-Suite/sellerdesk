import type { PropsWithChildren } from 'react';
import { useId } from 'react';
import { View } from 'react-native';

import { Text } from '../text';

import { FORM_FIELD_CLASSES, FORM_FIELD_ERROR_CLASSES, FORM_FIELD_HINT_CLASSES } from './constants';
import { FormFieldContext } from './formFieldContext';

export type FormFieldProps = PropsWithChildren<{
  error?: string;
  hint?: string;
  label: string;
}>;

// Groups a visible label, an input and an error or hint, linking the label to the input via context.
export function FormField({ children, error, hint, label }: FormFieldProps) {
  const labelId = useId();

  return (
    <FormFieldContext.Provider value={{ label, labelId, error, hint }}>
      <View className={FORM_FIELD_CLASSES}>
        <Text nativeID={labelId} variant="label">
          {label}
        </Text>
        {children}
        {error ? (
          <Text
            accessibilityRole="alert"
            className={FORM_FIELD_ERROR_CLASSES}
            selectable
            variant="caption"
          >
            {error}
          </Text>
        ) : hint ? (
          <Text className={FORM_FIELD_HINT_CLASSES} selectable variant="caption">
            {hint}
          </Text>
        ) : null}
      </View>
    </FormFieldContext.Provider>
  );
}
