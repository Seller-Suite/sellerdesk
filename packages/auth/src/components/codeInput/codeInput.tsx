import { OTP_LENGTH } from '@repo/contracts';
import { TextInput } from '@repo/ui';
import { useRef } from 'react';
import { View, type TextInput as NativeTextInput } from 'react-native';

import { CODE_INPUT_AUTOCOMPLETE } from './constants';
import { removeDigitAt, resolveIncomingText, writeDigitsAt } from './utils';

export type CodeInputProps = {
  value: string;
  onChangeValue: (value: string) => void;
  onSubmitEditing?: () => void;
  invalid?: boolean;
  disabled?: boolean;
  /** Focuses the first box when the code step opens. */
  autoFocus?: boolean;
};

// Six digit boxes for a verification code: typing advances, pasting or autofill fills several boxes, and Backspace steps back.
export function CodeInput({
  autoFocus = false,
  disabled = false,
  invalid = false,
  onChangeValue,
  onSubmitEditing,
  value,
}: CodeInputProps) {
  const boxRefs = useRef<(NativeTextInput | null)[]>([]);
  const boxIndexes = Array.from({ length: OTP_LENGTH }, (_, index) => index);

  // Moves keyboard focus to the box at the given index when that box is mounted.
  function focusBox(index: number) {
    boxRefs.current[index]?.focus();
  }

  // Replaces the entire code on a full paste or autofill; shorter edits affect the current box.
  function handleBoxChangeText(index: number, rawText: string) {
    if (rawText.length === 0) {
      if (index < value.length) onChangeValue(removeDigitAt(value, index));
      return;
    }
    const incomingDigits = rawText.replace(/\D/g, '');
    if (incomingDigits.length >= OTP_LENGTH) {
      onChangeValue(incomingDigits.slice(0, OTP_LENGTH));
      focusBox(OTP_LENGTH - 1);
      return;
    }
    const digits = resolveIncomingText(rawText, value.charAt(index)).replace(/\D/g, '');
    if (digits.length === 0) return;
    const writeResult = writeDigitsAt(value, index, digits);
    onChangeValue(writeResult.code);
    focusBox(writeResult.focusIndex);
  }

  // Backspace in an empty box removes the digit before it and moves focus back; a filled box is handled by its text change.
  function handleBoxKeyPress(index: number, key: string) {
    if (key !== 'Backspace' || index === 0 || value.charAt(index) !== '') return;
    onChangeValue(removeDigitAt(value, index - 1));
    focusBox(index - 1);
  }

  return (
    <View
      accessibilityLabel="Verification code"
      className="w-full flex-row gap-2 lg:gap-3"
      role="group"
    >
      {boxIndexes.map((index) => (
        <TextInput
          accessibilityLabel={`Digit ${index + 1} of ${OTP_LENGTH}`}
          autoComplete={index === 0 ? CODE_INPUT_AUTOCOMPLETE : undefined}
          autoFocus={autoFocus && index === 0}
          borderToken="input"
          className="min-w-0 flex-1"
          editable={!disabled}
          invalid={invalid}
          inputMode="numeric"
          key={index}
          keyboardType="number-pad"
          maxLength={OTP_LENGTH}
          onChangeText={(text) => handleBoxChangeText(index, text)}
          onKeyPress={(event) => handleBoxKeyPress(index, event.nativeEvent.key)}
          onSubmitEditing={onSubmitEditing}
          ref={(node) => {
            boxRefs.current[index] = node;
          }}
          returnKeyType="done"
          selectTextOnFocus
          textContentType={index === 0 ? 'oneTimeCode' : undefined}
          value={value.charAt(index)}
          variant="code"
        />
      ))}
    </View>
  );
}
