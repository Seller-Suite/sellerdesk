import type { InboxAttachmentsAppType } from '@repo/api';
import {
  inboxAttachmentIdParamSchema,
  inboxAttachmentDownloadRequestSchema,
  inboxAttachmentDownloadUrlSchema,
  inboxAttachmentUploadIdParamSchema,
  inboxAttachmentUploadReceiptRequestSchema,
  inboxAttachmentUploadReceiptSchema,
  isApprovedPrivateAttachmentUrl,
  isFreshAttachmentDownload,
  type AttachmentDownloadPolicy,
  type InboxAttachmentDownloadUrl,
  type InboxAttachmentUploadReceipt,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { toApiError } from './errors';

/** The typed Hono client for the staged private attachment routes. */
export type InboxAttachmentsClient = ReturnType<typeof hc<InboxAttachmentsAppType>>;

/** Optional cancellation signal for a request that may be abandoned. */
export type AttachmentRequestOptions = { signal?: AbortSignal };

/** The message of the error thrown when a success body does not answer the request that was sent. */
export const ATTACHMENT_RESPONSE_MISMATCH_MESSAGE =
  'The attachment response did not match the request.';

/** Thrown when a success body names another workspace, attachment or upload than the one asked for. */
export class AttachmentResponseMismatchError extends Error {
  constructor() {
    super(ATTACHMENT_RESPONSE_MISMATCH_MESSAGE);
    this.name = 'AttachmentResponseMismatchError';
  }
}

// Compares two ids case-insensitively, as a UUID may arrive in either case.
function isSameId(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

// Builds the typed attachment client with the same session transport as the main API client.
export function createInboxAttachmentsClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): InboxAttachmentsClient {
  const fetchImplementation = options.auth
    ? createAuthenticatedFetch(options.auth, options.fetch)
    : options.fetch;
  return hc<InboxAttachmentsAppType>(baseUrl, { fetch: fetchImplementation });
}

/**
 * Asks for one short-lived signed download URL for a copied attachment. Only an attachment id is sent (validated first), the
 * cache is bypassed, a non-success response throws an ApiError, and an answer for another workspace or attachment is refused.
 * The URL is returned to the caller and kept nowhere here.
 */
export async function getInboxAttachmentDownloadUrl(
  client: InboxAttachmentsClient,
  scope: { workspaceId: string; attachmentId: string; policy: AttachmentDownloadPolicy },
  { signal, now = Date.now }: AttachmentRequestOptions & { now?: () => number } = {}
): Promise<InboxAttachmentDownloadUrl> {
  const { attachmentId } = inboxAttachmentDownloadRequestSchema.parse({
    attachmentId: scope.attachmentId,
  });
  const { workspaceId } = inboxAttachmentIdParamSchema.parse({
    workspaceId: scope.workspaceId,
    attachmentId,
  });
  const policy = scope.policy && { ...scope.policy };
  if (
    !policy ||
    !isApprovedPrivateAttachmentUrl(policy.downloadUrlOrigin, policy.downloadUrlOrigin) ||
    !Number.isSafeInteger(policy.downloadUrlTtlSeconds) ||
    policy.downloadUrlTtlSeconds <= 0
  ) {
    throw new AttachmentResponseMismatchError();
  }
  if (signal?.aborted)
    throw Object.assign(new Error('Attachment request was retired'), { name: 'AbortError' });
  const response = await client.api.workspaces[':workspaceId'].inbox.attachments[
    ':attachmentId'
  ].url.$get({ param: { workspaceId, attachmentId } }, { init: { signal, cache: 'no-store' } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  if (response.status !== 200) throw new AttachmentResponseMismatchError();
  const download = inboxAttachmentDownloadUrlSchema.parse(await response.json());
  if (
    !isSameId(download.workspaceId, workspaceId) ||
    !isSameId(download.attachmentId, attachmentId) ||
    !isApprovedPrivateAttachmentUrl(download.url, policy.downloadUrlOrigin) ||
    !isFreshAttachmentDownload(download.expiresAt, now(), policy) ||
    signal?.aborted
  ) {
    throw new AttachmentResponseMismatchError();
  }
  return download;
}

/**
 * Reads the receipt of one's own upload reservation. Only an upload id is sent (validated first), the cache is bypassed, a
 * non-success response throws an ApiError, and an answer for another workspace or upload is refused.
 */
export async function getInboxAttachmentUploadReceipt(
  client: InboxAttachmentsClient,
  scope: { workspaceId: string; uploadId: string },
  { signal }: AttachmentRequestOptions = {}
): Promise<InboxAttachmentUploadReceipt> {
  const { uploadId } = inboxAttachmentUploadReceiptRequestSchema.parse({
    uploadId: scope.uploadId,
  });
  const { workspaceId } = inboxAttachmentUploadIdParamSchema.parse({
    workspaceId: scope.workspaceId,
    uploadId,
  });
  if (signal?.aborted)
    throw Object.assign(new Error('Attachment request was retired'), { name: 'AbortError' });
  const response = await client.api.workspaces[':workspaceId'].inbox.attachments.uploads[
    ':uploadId'
  ].$get({ param: { workspaceId, uploadId } }, { init: { signal, cache: 'no-store' } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  if (response.status !== 200) throw new AttachmentResponseMismatchError();
  const receipt = inboxAttachmentUploadReceiptSchema.parse(await response.json());
  if (
    !isSameId(receipt.workspaceId, workspaceId) ||
    !isSameId(receipt.uploadId, uploadId) ||
    signal?.aborted
  ) {
    throw new AttachmentResponseMismatchError();
  }
  return receipt;
}
