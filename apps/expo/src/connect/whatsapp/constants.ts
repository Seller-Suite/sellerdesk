/** The one exact origin Meta's Embedded Signup posts its messages from; no other facebook.com host and no look-alike is accepted. */
export const SIGNUP_MESSAGE_ORIGIN = 'https://www.facebook.com';

/** Random bytes in the per-launch nonce the dialog's messages must echo. */
export const LAUNCH_NONCE_BYTES = 16;

/** `type` of the message Meta posts when the signup dialog reports progress. */
export const EMBEDDED_SIGNUP_MESSAGE_TYPE = 'WA_EMBEDDED_SIGNUP';

/** Names of the fragment parameters the setup link carries. */
export const FRAGMENT_PARAMS = { ticket: 'ticket', workspaceId: 'workspaceId' } as const;

/** Path and prefix of the return link the server builds, used to refuse any other destination. */
export const RETURN_LINK_PATH = 'connect/return';

/** Meta business and phone number identifiers are decimal strings. */
export const META_IDENTIFIER_PATTERN = /^\d{1,32}$/;

export const MAX_RETURN_URL_LENGTH = 2048;
