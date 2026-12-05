import { createContext, useContext } from 'react';

export type FormFieldContextValue = {
  label: string;
  labelId: string;
  error?: string;
  hint?: string;
  required: boolean;
};

// Carries the label text, label id and messages from a FormField to the TextInput inside it.
export const FormFieldContext = createContext<FormFieldContextValue | null>(null);

// Returns the enclosing FormField's label id and messages, or null when used outside a FormField.
export function useFormFieldContext(): FormFieldContextValue | null {
  return useContext(FormFieldContext);
}
