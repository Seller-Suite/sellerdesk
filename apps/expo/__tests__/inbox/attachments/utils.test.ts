import { ApiError, AttachmentResponseMismatchError } from '@repo/api-client';

import {
  classifyDownloadFailure,
  describeAttachmentRow,
  formatAttachmentSize,
  isSameAttachmentId,
  readDownloadState,
  resolveFileName,
  truncateForDisplay,
  withDownloadState,
} from '@/inbox/attachments/utils';
import type { AttachmentDownloadState } from '@/inbox/attachments/types';

import { buildTrayAttachment } from '../../utils/fakeAttachments';
import { uuid } from '../../utils/fakeInboxServer';

const ATTACHMENT_ID = uuid(701);
const OTHER_ID = uuid(702);

describe('classifyDownloadFailure', () => {
  it.each([
    [new ApiError(403, 'forbidden', 'x'), 'denied'],
    [new ApiError(404, 'attachment_not_found', 'x'), 'notFound'],
    [new ApiError(503, 'service_unavailable', 'x'), 'unavailable'],
    [new ApiError(500, 'internal_error', 'x'), 'unavailable'],
    [new ApiError(401, 'unauthorized', 'x'), 'denied'],
    [new ApiError(422, 'validation_failed', 'x'), 'unavailable'],
    [new AttachmentResponseMismatchError(), 'mismatch'],
    [new TypeError('Network request failed'), 'network'],
    ['unexpected', 'network'],
  ])('sorts %p into %s', (error, failure) => {
    expect(classifyDownloadFailure(error)).toBe(failure);
  });

  it('does not count an abort as a failure, whichever way it is thrown', () => {
    expect(classifyDownloadFailure(new DOMException('Aborted', 'AbortError'))).toBeNull();
    expect(classifyDownloadFailure({ name: 'AbortError' })).toBeNull();
  });
});

describe('isSameAttachmentId', () => {
  it('matches ids that differ only in letter case, and no other ids', () => {
    expect(isSameAttachmentId(ATTACHMENT_ID, ATTACHMENT_ID.toUpperCase())).toBe(true);
    expect(isSameAttachmentId(ATTACHMENT_ID, OTHER_ID)).toBe(false);
  });
});

describe('withDownloadState and readDownloadState', () => {
  it('reads an untouched attachment as idle and keeps only the attachments it has touched', () => {
    const loading: AttachmentDownloadState = { status: 'loading' };
    const set = withDownloadState({}, ATTACHMENT_ID, loading);
    expect(readDownloadState(set, ATTACHMENT_ID)).toEqual(loading);
    expect(readDownloadState(set, OTHER_ID)).toEqual({ status: 'idle' });
    const cleared = withDownloadState(set, ATTACHMENT_ID, { status: 'idle' });
    expect(cleared).toEqual({});
    expect(set).toEqual({ [ATTACHMENT_ID]: loading });
  });
});

describe('resolveFileName', () => {
  // U+202E (right-to-left override) and U+202C (pop) can disguise a file's real extension; U+200B is a zero-width space.
  const RTL_OVERRIDE = String.fromCharCode(0x202e);
  const POP_DIRECTIONAL = String.fromCharCode(0x202c);
  const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

  it('removes control and bidi marks, collapses whitespace and trims', () => {
    expect(resolveFileName(RTL_OVERRIDE + 'gnp.exe' + POP_DIRECTIONAL)).toBe('gnp.exe');
    expect(resolveFileName('  Bill\n\t  March  .pdf ')).toBe('Bill March .pdf');
    expect(resolveFileName('a' + ZERO_WIDTH_SPACE + 'b')).toBe('ab');
  });

  it('returns null for a missing, blank or invisible-only name', () => {
    expect(resolveFileName(null)).toBeNull();
    expect(resolveFileName('')).toBeNull();
    expect(resolveFileName('   ' + ZERO_WIDTH_SPACE + ' ')).toBeNull();
  });
});

describe('truncateForDisplay', () => {
  it('leaves a short name as it is', () => {
    expect(truncateForDisplay('invoice.pdf', 20)).toBe('invoice.pdf');
  });

  it('cuts a long name to the limit with an ellipsis, counting code points', () => {
    const cut = truncateForDisplay('x'.repeat(200));
    expect(Array.from(cut)).toHaveLength(80);
    expect(cut.endsWith('…')).toBe(true);
    // Each emoji is one code point, so it is never split in half.
    expect(truncateForDisplay('🙂'.repeat(5), 3)).toBe('🙂🙂…');
  });
});

describe('formatAttachmentSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [2.5 * 1024 * 1024, '2.5 MB'],
  ])('formats %p bytes as %s', (bytes, label) => {
    expect(formatAttachmentSize(bytes)).toBe(label);
  });

  it('shows no size when the size is unknown or invalid', () => {
    expect(formatAttachmentSize(null)).toBeNull();
    expect(formatAttachmentSize(-1)).toBeNull();
    expect(formatAttachmentSize(Number.NaN)).toBeNull();
  });
});

describe('describeAttachmentRow', () => {
  const copied = buildTrayAttachment(1);

  it('offers Open on a copied attachment that has not been asked for yet, with no notice', () => {
    expect(describeAttachmentRow(copied, { status: 'idle' })).toMatchObject({
      canOpen: true,
      isOpening: false,
      canRetry: false,
      notice: null,
    });
  });

  it('shows the busy Open action with an Opening notice while the URL is being asked for', () => {
    expect(describeAttachmentRow(copied, { status: 'loading' })).toMatchObject({
      canOpen: true,
      isOpening: true,
      notice: { text: 'Opening…', tone: 'muted' },
    });
  });

  it('keeps Open after a success and says it opened', () => {
    expect(describeAttachmentRow(copied, { status: 'opened' })).toMatchObject({
      canOpen: true,
      isOpening: false,
      notice: { text: 'Opened.', tone: 'muted' },
    });
  });

  it.each([
    ['denied', false, 'You do not have permission to open this attachment.'],
    ['notFound', false, 'This attachment is no longer available.'],
    ['unavailable', true, 'This attachment could not be opened. Try again.'],
    ['network', true, 'Check your connection and try again.'],
    [
      'mismatch',
      true,
      'The server answered for a different attachment, so nothing was opened. Try again.',
    ],
  ] as const)('after a %s failure, offers Retry %s and explains it', (failure, canRetry, text) => {
    expect(describeAttachmentRow(copied, { status: 'failed', failure })).toMatchObject({
      canOpen: false,
      isOpening: false,
      canRetry,
      notice: { text, tone: 'error' },
    });
  });

  it.each([
    ['pending', 'Still copying', 'muted'],
    ['failed', 'Copy failed', 'error'],
    ['expired', 'No longer available', 'muted'],
  ] as const)('never offers an action for a %s copy, and says so', (copyStatus, text, tone) => {
    const row = describeAttachmentRow(buildTrayAttachment(2, { copyStatus }), { status: 'idle' });
    expect(row).toMatchObject({ canOpen: false, isOpening: false, canRetry: false });
    expect(row.notice).toEqual({ text, tone });
  });

  it('shows the fallback name and no kind caption when the file name is missing', () => {
    const row = describeAttachmentRow(buildTrayAttachment(3, { kind: 'image', fileName: null }), {
      status: 'idle',
    });
    expect(row).toMatchObject({
      name: 'Unnamed image',
      accessibleName: 'Unnamed image',
      kindLabel: null,
    });
  });

  it('shows the kind caption beside a real file name', () => {
    const row = describeAttachmentRow(
      buildTrayAttachment(4, { kind: 'audio', fileName: 'note.ogg' }),
      { status: 'idle' }
    );
    expect(row).toMatchObject({ name: 'note.ogg', kindLabel: 'Audio' });
  });

  it('cuts a long name on screen but keeps the whole name for speech', () => {
    const longName = `${'a'.repeat(120)}.pdf`;
    const row = describeAttachmentRow(buildTrayAttachment(5, { fileName: longName }), {
      status: 'idle',
    });
    expect(Array.from(row.name)).toHaveLength(80);
    expect(row.accessibleName).toBe(longName);
  });

  it('hides the size when the byte size is unknown', () => {
    expect(
      describeAttachmentRow(buildTrayAttachment(6, { byteSize: null }), { status: 'idle' })
        .sizeLabel
    ).toBeNull();
  });
});
