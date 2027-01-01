/** How long a draft stays current; after this the seller is told to ask again, since stock and price may have moved. */
export const DRAFT_STALE_AFTER_MS = 5 * 60 * 1000;

/** Fixed screen text. Nothing from the server's error body or a provider is ever shown as an error. */
export const AI_COPILOT_STRINGS = {
  TITLE: 'Assistant draft',
  INTRO:
    'The assistant reads the customer-visible messages in this conversation and drafts a suggestion for you. It never sends a message, creates an order or changes stock.',
  REQUEST: 'Draft with assistant',
  REQUEST_AGAIN: 'Ask again',
  LOADING: 'Preparing a draft…',
  LOADING_SCOPE: 'Loading assistant…',
  CANCELED: 'Request canceled. Nothing was drafted.',
  CANCEL: 'Cancel',
  RETRY: 'Try again',
  NO_ACCESS: 'You do not have access to the assistant in this workspace.',
  DRAFT_ONLY: 'Draft only. Review it before you use it. Nothing has been sent.',
  STALE: 'This draft is more than a few minutes old. Ask again to refresh stock and prices.',
  REJECTED: 'Draft rejected. Nothing was sent or saved.',
  REPLY_LABEL: 'Suggested reply (you can edit it)',
  REPLY_EDITED: 'You edited this suggestion.',
  COPY_REPLY: 'Copy reply',
  COPY_SUMMARY: 'Copy summary',
  COPIED: 'Copied. Paste it into the composer yourself; nothing has been sent.',
  COPY_FAILED: 'Could not copy. Select the text and copy it manually.',
  RESET: 'Reset to suggestion',
  REJECT: 'Reject draft',
  DISMISS: 'Dismiss',
  ORDER_DRAFT:
    'Draft order. It is not created: no stock is held and nothing is recorded as confirmed or paid. Create the order yourself from the order flow.',
  HANDOFF_TITLE: 'Needs a person',
} as const;

/** Seller-facing wording for each reason the assistant hands a conversation to a person. */
export const HANDOFF_REASON_LABELS = {
  unclear: 'The request is unclear.',
  sensitive: 'The request is sensitive.',
  disputed: 'The request is disputed.',
  out_of_policy: 'The request is outside your policies.',
  unavailable_data: 'Some information was not available.',
} as const;

/** The error messages shown for each kind of failure. */
export const AI_COPILOT_ERROR_MESSAGES = {
  NOT_CONFIGURED: 'The assistant is not set up for this workspace yet. Please reply manually.',
  NO_ACCESS: 'You do not have access to the assistant for this conversation.',
  GONE: 'This conversation is no longer available.',
  NO_MESSAGES: 'This conversation has no messages the assistant can read yet.',
  OFFLINE: 'You are offline, so nothing was requested. Reconnect and ask again.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
  RETIRED:
    'The request was canceled because the conversation or your session changed. Nothing was drafted.',
  SCOPE: 'The draft was for a different conversation and was discarded. Please ask again.',
  GENERIC: 'Could not prepare a draft. Check your connection and try again.',
} as const;

/** Fixed text of the host that opens the panel from a conversation. */
export const AI_COPILOT_HOST_STRINGS = {
  OPEN: 'Assistant',
  OPEN_HINT:
    'Opens a draft-only assistant for this conversation. It never sends or creates anything.',
  DIALOG_TITLE: 'Assistant',
  CLOSE: 'Close assistant',
} as const;

/** This entry is staged until the actual Inbox mount and provider/session policy are reviewed. */
export const AI_COPILOT_CONVERSATION_ENTRY_MOUNTED = false;
