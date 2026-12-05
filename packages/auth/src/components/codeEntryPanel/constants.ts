import { OTP_EXPIRY_SECONDS } from '@repo/contracts';

import { formatMinutes } from '../../utils';

/** Heading, error text and expiry copy for the incorrect and expired code states. */
export const CODE_ENTRY_STATUS_COPY = {
  incorrect: {
    heading: 'That code isn’t right',
    error: 'Check the 6 digits and try again. Use the latest code we sent.',
  },
  expired: {
    heading: 'Your code has expired',
    error: 'This code has expired. Request a new code to continue.',
  },
} as const;

/** Note under the digits while the code is valid. */
export const CODE_EXPIRY_NOTE = `Your code expires in ${formatMinutes(OTP_EXPIRY_SECONDS / 60)}.`;

/** Message under the expired-code action once the resend cooldown has ended. */
export const CODE_RESEND_AVAILABLE_NOTE = 'You can request a new code now.';

/** Reminder to check spam and junk folders, shown at the foot of the form. */
export const CODE_SPAM_NOTE = 'Can’t find it? Check your spam or junk folder.';

/** Label for the native-only link that fills the code from the clipboard. */
export const CODE_PASTE_LABEL = 'Paste code from email';

/** Hint for the submit button while fewer than six digits are entered. */
export const CODE_INCOMPLETE_HINT = 'Enter all six digits to continue.';

/** Label for the expired-state action that requests a new code. */
export const CODE_SEND_NEW_LABEL = 'Send a new code';
