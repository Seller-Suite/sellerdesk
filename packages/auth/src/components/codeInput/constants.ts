import { Platform } from 'react-native';

// Autofill hint for the first box: the web token for one-time codes, and the Android SMS code hint elsewhere.
export const CODE_INPUT_AUTOCOMPLETE = Platform.select<'one-time-code' | 'sms-otp'>({
  web: 'one-time-code',
  default: 'sms-otp',
});

// Placeholder shown in an empty box, in the muted text colour from the text field.
export const CODE_INPUT_PLACEHOLDER = '–';
