import {
  createInboxAttachmentsClient,
  getInboxAttachmentDownloadUrl,
  type ApiClientOptions,
} from '@repo/api-client';

import type { AttachmentDownloadPolicy } from '@repo/contracts';

import type { InboxAttachmentsApi } from './types';

// Binds the attachment routes to one API base URL, session transport and workspace, so every call is scoped to that workspace.
export function createInboxAttachmentsApi(
  baseUrl: string,
  workspaceId: string,
  policy: AttachmentDownloadPolicy,
  options: ApiClientOptions & { now?: () => number } = {}
): InboxAttachmentsApi {
  const client = createInboxAttachmentsClient(baseUrl, options);
  return {
    // Asks for one signed URL for an attachment of this workspace; the signal lets the caller abandon the request.
    loadDownloadUrl: (attachmentId, requestOptions) =>
      getInboxAttachmentDownloadUrl(
        client,
        { workspaceId, attachmentId, policy },
        { ...requestOptions, now: options.now }
      ),
  };
}
