import { inboxAttachmentDownloadUrlSchema, type InboxAttachmentDownloadUrl } from '@repo/contracts';
import type { Database } from '@repo/database';

import { AttachmentError } from './errors';
import { findDownloadableAttachment } from './queries';
import type { AttachmentActor, AttachmentPolicy, AttachmentStorage } from './types';

/**
 * Issues one signed download URL for a copied attachment the actor may read. The row is found with a workspace predicate and a
 * fresh actor check; the key comes only from that row, never from the request. The URL is returned to the caller and is never
 * stored, cached or logged here, and a storage failure carries no key, URL or provider text out of this function.
 */
export async function issueAttachmentDownloadUrl({
  workspaceId,
  attachmentId,
  db,
  storage,
  policy,
  actor,
  now,
  recheckSessionActor,
  signal,
}: {
  workspaceId: string;
  attachmentId: string;
  db: Database;
  storage: AttachmentStorage;
  policy: AttachmentPolicy;
  actor: AttachmentActor;
  now: () => Date;
  /** Re-reads the actual request's live authentication after the external await. */
  recheckSessionActor: () => Promise<boolean>;
  signal?: AbortSignal;
}): Promise<InboxAttachmentDownloadUrl> {
  const attachment = await findDownloadableAttachment(workspaceId, db, actor, attachmentId);
  const start = now().getTime();
  const ttl = policy.downloadUrlTtlSeconds;
  const approvedOrigin = policy.downloadUrlOrigin;
  const deadlineMs = start + ttl * 1000;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(new Date(deadlineMs).getTime()) ||
    signal?.aborted
  ) {
    throw new AttachmentError('attachment_unavailable');
  }
  let signedUrl: string;
  let expiry: number;
  try {
    const signed = await storage.createDownloadUrl({
      key: attachment.storagePath,
      expiresInSeconds: ttl,
      expiresNoLaterThan: new Date(deadlineMs),
      contentType: attachment.contentType,
      fileName: attachment.fileName,
      disposition: 'attachment',
      signal,
    });
    signedUrl = signed.url;
    expiry = signed.expiresAt instanceof Date ? signed.expiresAt.getTime() : Number.NaN;
  } catch {
    throw new AttachmentError('attachment_unavailable');
  }
  if (signal?.aborted) throw new AttachmentError('attachment_unavailable');
  let stillAuthenticated: boolean;
  try {
    stillAuthenticated = await recheckSessionActor();
  } catch {
    throw new AttachmentError('attachment_unavailable');
  }
  if (!stillAuthenticated) throw new Error('unauthorized');
  // The external signer ran outside the read snapshot. Revalidate the real actor and exact row before returning its URL.
  const fresh = await findDownloadableAttachment(workspaceId, db, actor, attachmentId);
  if (
    fresh.messageId !== attachment.messageId ||
    fresh.version !== attachment.version ||
    fresh.storagePath !== attachment.storagePath ||
    fresh.kind !== attachment.kind ||
    fresh.fileName !== attachment.fileName ||
    fresh.contentType !== attachment.contentType ||
    fresh.byteSize !== attachment.byteSize
  ) {
    throw new AttachmentError('attachment_not_found');
  }
  // The second database snapshot itself awaited. Do not return a URL if the original request's
  // session disappeared or changed while that snapshot was being read.
  try {
    stillAuthenticated = await recheckSessionActor();
  } catch {
    throw new AttachmentError('attachment_unavailable');
  }
  if (!stillAuthenticated) throw new Error('unauthorized');
  let origin: string;
  try {
    origin = new URL(signedUrl).origin;
  } catch {
    throw new AttachmentError('attachment_unavailable');
  }
  const current = now().getTime();
  if (
    signal?.aborted ||
    origin !== approvedOrigin ||
    !Number.isFinite(expiry) ||
    !Number.isFinite(current) ||
    expiry <= current ||
    expiry > deadlineMs
  ) {
    throw new AttachmentError('attachment_unavailable');
  }
  const parsed = inboxAttachmentDownloadUrlSchema.safeParse({
    workspaceId,
    attachmentId: attachment.id,
    url: signedUrl,
    expiresAt: new Date(expiry).toISOString(),
    kind: attachment.kind,
    contentType: attachment.contentType,
    fileName: attachment.fileName,
    byteSize: attachment.byteSize,
  });
  if (!parsed.success) throw new AttachmentError('attachment_unavailable');
  return parsed.data;
}
