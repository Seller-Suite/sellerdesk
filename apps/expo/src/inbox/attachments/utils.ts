import { ApiError, AttachmentResponseMismatchError } from '@repo/api-client';

import {
  ATTACHMENT_FALLBACK_NAMES,
  ATTACHMENT_KIND_LABELS,
  ATTACHMENT_NAME_DISPLAY_LIMIT,
  ATTACHMENT_SIZE_STEP,
  ATTACHMENT_SIZE_UNITS,
  IDLE_DOWNLOAD_STATE,
  NAME_WHITESPACE,
  RETRYABLE_FAILURES,
  UNSAFE_NAME_CHARACTERS,
} from './constants';
import { ATTACHMENT_TRAY_STRINGS } from './strings';
import type {
  AttachmentCopyStatus,
  AttachmentDownloadFailure,
  AttachmentDownloadMap,
  AttachmentDownloadState,
  AttachmentRowView,
  AttachmentTrayItem,
} from './types';

/** True for an abort error, which means a request was cancelled on purpose rather than failing. */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  );
}

/** Sorts a failed open into the kind the tray explains; an abort returns null because it is not a failure. */
export function classifyDownloadFailure(error: unknown): AttachmentDownloadFailure | null {
  if (isAbortError(error)) return null;
  if (error instanceof AttachmentResponseMismatchError) return 'mismatch';
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return 'denied';
    if (error.status === 404) return 'notFound';
    return 'unavailable';
  }
  return 'network';
}

/** Compares two attachment ids ignoring letter case, since a UUID may arrive in either case. */
export function isSameAttachmentId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Reads one attachment's open state, treating an attachment the hook has never touched as idle. */
export function readDownloadState(
  downloads: AttachmentDownloadMap,
  attachmentId: string
): AttachmentDownloadState {
  return downloads[attachmentId] ?? IDLE_DOWNLOAD_STATE;
}

/** Returns a copy of the open-state map with one attachment set; idle removes the entry, so the map keeps only what was touched. */
export function withDownloadState(
  downloads: AttachmentDownloadMap,
  attachmentId: string,
  next: AttachmentDownloadState
): AttachmentDownloadMap {
  const copy: Record<string, AttachmentDownloadState> = { ...downloads };
  if (next.status === 'idle') {
    Reflect.deleteProperty(copy, attachmentId);
  } else {
    copy[attachmentId] = next;
  }
  return copy;
}

/** Turns a provider file name into a safe one for display: no controls or bidi marks, single spaces, trimmed; null when nothing is left. */
export function resolveFileName(fileName: string | null): string | null {
  if (fileName === null) return null;
  const cleaned = fileName.replace(NAME_WHITESPACE, ' ').replace(UNSAFE_NAME_CHARACTERS, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** Cuts a name to the display limit by code point, adding an ellipsis, so no character is split in half. */
export function truncateForDisplay(text: string, limit = ATTACHMENT_NAME_DISPLAY_LIMIT): string {
  const characters = Array.from(text);
  if (characters.length <= limit) return text;
  return `${characters.slice(0, limit - 1).join('')}…`;
}

/** Formats a byte count as a short human size such as "512 B" or "2.5 MB"; null when the size is unknown or invalid. */
export function formatAttachmentSize(byteSize: number | null): string | null {
  if (byteSize === null || !Number.isFinite(byteSize) || byteSize < 0) return null;
  let value = byteSize;
  let unitIndex = 0;
  while (value >= ATTACHMENT_SIZE_STEP && unitIndex < ATTACHMENT_SIZE_UNITS.length - 1) {
    value /= ATTACHMENT_SIZE_STEP;
    unitIndex += 1;
  }
  const shown = unitIndex === 0 ? value : Number(value.toFixed(1));
  return `${shown} ${ATTACHMENT_SIZE_UNITS[unitIndex]}`;
}

/** The notice for an attachment that cannot be opened because its copy is not ready or did not succeed. */
function copyStatusNotice(copyStatus: Exclude<AttachmentCopyStatus, 'copied'>) {
  return {
    text: ATTACHMENT_TRAY_STRINGS.copyNotices[copyStatus],
    tone: copyStatus === 'failed' ? ('error' as const) : ('muted' as const),
  };
}

/** Turns one item and its open state into the row the tray draws: its names, kind, size, the actions it may show and one notice. */
export function describeAttachmentRow(
  item: AttachmentTrayItem,
  state: AttachmentDownloadState
): AttachmentRowView {
  const { copyStatus, kind } = item;
  const fileName = resolveFileName(item.fileName);
  const accessibleName = fileName ?? ATTACHMENT_FALLBACK_NAMES[kind];
  const shared = {
    name: truncateForDisplay(accessibleName),
    accessibleName,
    kindLabel: fileName ? ATTACHMENT_KIND_LABELS[kind] : null,
    sizeLabel: formatAttachmentSize(item.byteSize),
  };
  if (copyStatus !== 'copied') {
    return {
      ...shared,
      canOpen: false,
      isOpening: false,
      canRetry: false,
      notice: copyStatusNotice(copyStatus),
    };
  }
  if (state.status === 'failed') {
    return {
      ...shared,
      canOpen: false,
      isOpening: false,
      canRetry: RETRYABLE_FAILURES.includes(state.failure),
      notice: { text: ATTACHMENT_TRAY_STRINGS.failures[state.failure], tone: 'error' },
    };
  }
  if (state.status === 'loading') {
    return {
      ...shared,
      canOpen: true,
      isOpening: true,
      canRetry: false,
      notice: { text: ATTACHMENT_TRAY_STRINGS.opening, tone: 'muted' },
    };
  }
  if (state.status === 'opened') {
    return {
      ...shared,
      canOpen: true,
      isOpening: false,
      canRetry: false,
      notice: { text: ATTACHMENT_TRAY_STRINGS.opened, tone: 'muted' },
    };
  }
  return { ...shared, canOpen: true, isOpening: false, canRetry: false, notice: null };
}
