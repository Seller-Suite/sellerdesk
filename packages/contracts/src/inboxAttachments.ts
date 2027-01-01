import { z } from 'zod';

import { ATTACHMENT_KINDS, UPLOAD_STATES } from './inbox/constants';

/** Longest file name an attachment row can hold (matches the `inbox_message_attachments` char_length check). */
export const INBOX_ATTACHMENT_FILE_NAME_MAX_LENGTH = 255;
/** Longest signed download URL a client accepts; a longer one is refused rather than handed to a browser. */
export const INBOX_ATTACHMENT_URL_MAX_LENGTH = 4096;

/** Parse once and retain the validated URL; the raw string checks also reject syntax that URL normalizes. */
function parsePrivateAttachmentHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    const authority = value.slice('https://'.length).split(/[/?#]/, 1)[0];
    const valid =
      !!authority &&
      !authority.includes('@') &&
      !value.includes('#') &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      value.startsWith('https://') &&
      value.length <= INBOX_ATTACHMENT_URL_MAX_LENGTH &&
      !value.includes('\\') &&
      !/[\p{Cc}\p{Cf}\s]/u.test(value);
    return valid ? url : null;
  } catch {
    return null;
  }
}

/**
 * A browser hand-off accepts HTTPS only, without embedded credentials or fragments.
 * The host must separately prove the exact approved origin and fresh expiry.
 */
export function isPrivateAttachmentHttpsUrl(value: string): boolean {
  return parsePrivateAttachmentHttpsUrl(value) !== null;
}

/** The exact approved origin is a canonical HTTPS origin, not a wildcard or a path. */
export function isApprovedPrivateAttachmentUrl(value: string, origin: string): boolean {
  const url = parsePrivateAttachmentHttpsUrl(value);
  if (!url) return false;
  const approved = parsePrivateAttachmentHttpsUrl(origin);
  return approved !== null && approved.origin === origin && url.origin === origin;
}

/** No default policy: both client and server receive explicit approved origin and duration before hand-off. */
export type AttachmentDownloadPolicy = {
  downloadUrlOrigin: string;
  downloadUrlTtlSeconds: number;
};

export function isFreshAttachmentDownload(
  expiresAt: string,
  nowMs: number,
  policy: AttachmentDownloadPolicy
): boolean {
  const expiry = Date.parse(expiresAt);
  const maximum = nowMs + policy.downloadUrlTtlSeconds * 1000;
  return (
    z.iso.datetime().safeParse(expiresAt).success &&
    Number.isSafeInteger(policy.downloadUrlTtlSeconds) &&
    policy.downloadUrlTtlSeconds > 0 &&
    Number.isFinite(nowMs) &&
    Number.isFinite(expiry) &&
    Number.isFinite(maximum) &&
    expiry > nowMs &&
    expiry <= maximum
  );
}

/** The path parameters of the signed download URL route: the workspace and one attachment id. */
export const inboxAttachmentIdParamSchema = z.object({
  workspaceId: z.uuid(),
  attachmentId: z.uuid(),
});

/** The path parameters of the upload receipt route: the workspace and one upload id. */
export const inboxAttachmentUploadIdParamSchema = z.object({
  workspaceId: z.uuid(),
  uploadId: z.uuid(),
});

/**
 * A short-lived signed download URL for one copied attachment. It names the workspace and attachment it was issued for so a client
 * can refuse an answer meant for another one. The storage key, bucket and storage path never travel in it, and the URL is issued
 * per request: it is never stored, cached or logged.
 */
export const inboxAttachmentDownloadUrlSchema = z.strictObject({
  workspaceId: z.uuid(),
  attachmentId: z.uuid(),
  url: z.string().max(INBOX_ATTACHMENT_URL_MAX_LENGTH).refine(isPrivateAttachmentHttpsUrl),
  expiresAt: z.iso.datetime(),
  kind: z.enum(ATTACHMENT_KINDS),
  contentType: z.string().min(1).max(255).nullable(),
  fileName: z.string().min(1).max(INBOX_ATTACHMENT_FILE_NAME_MAX_LENGTH).nullable(),
  byteSize: z.int().nonnegative().nullable(),
});

/**
 * The receipt of one outbound upload reservation, readable only by the member who made it. It reports the state the server holds;
 * it never carries a storage key or a signed URL, and a validated state is the server's answer, not the client's.
 */
export const inboxAttachmentUploadReceiptSchema = z.strictObject({
  workspaceId: z.uuid(),
  uploadId: z.uuid(),
  kind: z.enum(ATTACHMENT_KINDS),
  status: z.enum(UPLOAD_STATES),
  declaredContentType: z.string().min(1).max(255),
  declaredByteSize: z.int().positive(),
  expiresAt: z.iso.datetime(),
  consumed: z.boolean(),
});

/** What a client may ask for: only an attachment id. The workspace comes from the path. */
export const inboxAttachmentDownloadRequestSchema = z.strictObject({ attachmentId: z.uuid() });

/** What a client may ask for: only an upload id. The workspace comes from the path. */
export const inboxAttachmentUploadReceiptRequestSchema = z.strictObject({ uploadId: z.uuid() });

export type InboxAttachmentDownloadUrl = z.infer<typeof inboxAttachmentDownloadUrlSchema>;
export type InboxAttachmentUploadReceipt = z.infer<typeof inboxAttachmentUploadReceiptSchema>;
