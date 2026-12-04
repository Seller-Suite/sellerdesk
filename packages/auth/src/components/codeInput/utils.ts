import { OTP_LENGTH } from '@repo/contracts';

/** Result of writing digits into the code: the updated code and the box that should receive focus next. */
export type DigitWriteResult = {
  code: string;
  focusIndex: number;
};

/** Writes digits into the code starting at a position, replacing the digits they cover and keeping the rest. */
export function writeDigitsAt(code: string, index: number, digits: string): DigitWriteResult {
  const startIndex = Math.min(index, code.length);
  const updatedCode = (
    code.slice(0, startIndex) +
    digits +
    code.slice(startIndex + digits.length)
  ).slice(0, OTP_LENGTH);
  const focusIndex = Math.min(startIndex + digits.length, OTP_LENGTH - 1);
  return { code: updatedCode, focusIndex };
}

/** Removes the digit at a position; later digits move one place left. */
export function removeDigitAt(code: string, index: number): string {
  return code.slice(0, index) + code.slice(index + 1);
}

/** Returns the text to use from a box's input: when a box already holds a digit and the new text starts with it, that digit is dropped. */
export function resolveIncomingText(rawText: string, existingCharacter: string): string {
  const isTypedOver =
    rawText.length > 1 && existingCharacter !== '' && rawText.startsWith(existingCharacter);
  return isTypedOver ? rawText.slice(existingCharacter.length) : rawText;
}
