import type {
  AttachmentDownloadFailure,
  AttachmentDownloadState,
  AttachmentTrayKind,
} from './types';

/** The kind caption of a row whose attachment has its own file name; the icon set has no media glyphs, so the kind is written out. */
export const ATTACHMENT_KIND_LABELS: Record<AttachmentTrayKind, string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  file: 'File',
  location: 'Location',
  contact: 'Contact',
  sticker: 'Sticker',
  story: 'Story',
  share: 'Shared item',
  unsupported: 'Unsupported attachment',
};

/** The name shown when an attachment has no usable file name, so a row never reads as blank. */
export const ATTACHMENT_FALLBACK_NAMES: Record<AttachmentTrayKind, string> = {
  image: 'Unnamed image',
  video: 'Unnamed video',
  audio: 'Unnamed audio',
  file: 'Unnamed file',
  location: 'Shared location',
  contact: 'Shared contact',
  sticker: 'Sticker',
  story: 'Story',
  share: 'Shared item',
  unsupported: 'Unsupported attachment',
};

/** The longest name shown on screen before it is cut with an ellipsis; the spoken name is never cut. */
export const ATTACHMENT_NAME_DISPLAY_LIMIT = 80;

/** Control and invisible format characters, including bidi overrides, removed from a file name before it is shown. */
export const UNSAFE_NAME_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;

/** Runs of whitespace, each collapsed to one space in a file name. */
export const NAME_WHITESPACE = /\s+/gu;

/** Failures a Retry can help with; a denial or a missing attachment is final, so it offers no Retry. */
export const RETRYABLE_FAILURES: readonly AttachmentDownloadFailure[] = [
  'unavailable',
  'network',
  'mismatch',
];

/** The open state of an attachment nobody has asked to open. */
export const IDLE_DOWNLOAD_STATE: AttachmentDownloadState = { status: 'idle' };

/** Minimum 44 pt touch target for the row actions, so Open and Retry are easy to press on native and narrow web. */
export const ATTACHMENT_ACTION_CLASS = 'min-h-11';

/** Byte units of the size label, from bytes up to megabytes, and the factor between two of them. */
export const ATTACHMENT_SIZE_UNITS = ['B', 'KB', 'MB'] as const;
export const ATTACHMENT_SIZE_STEP = 1024;
