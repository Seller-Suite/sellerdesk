/** The statuses of an unconsumed upload row; these are the rows an expiry cleanup may remove. */
export const CLEANABLE_UPLOAD_STATUSES = ['pending', 'validated', 'rejected'] as const;

export const ATTACHMENT_MESSAGES = {
  NOT_FOUND: 'Attachment not found.',
  UNAVAILABLE: 'Attachments are not available right now.',
  CHECK_REQUEST: 'Check the request.',
} as const;

/**
 * The activation gate of the attachment routes. It is a literal `false`, not an environment value: nothing turns the routes on
 * until the central Inbox owner applies the staged host patch, approves the policy and flips this deliberately in review.
 */
export const INBOX_ATTACHMENTS_ENABLED = false as boolean;
