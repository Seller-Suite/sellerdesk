import type { InboxAttachmentUploadReceipt } from '@repo/contracts';
import {
  inboxAttachmentUploads as uploads,
  inboxMessageAttachments as attachments,
  inboxMessages as messages,
  type Database,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';

import { authorizeInboxActor } from '../inbox/repository';
import { AttachmentError } from './errors';
import type {
  AttachmentActor,
  AttachmentReceiptOwnerReader,
  DownloadableAttachment,
} from './types';
import { isWorkspaceStorageKey, toSafeByteSize } from './utils';

// Each read is one read-only repeatable-read snapshot, so the actor check and the row share a point in time.
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/**
 * Finds one copied, still-present attachment of this workspace for a member who may read the inbox. The real session actor (bound
 * user, active member and workspace, current role, claimed inbox.read) is revalidated in the same snapshot. Anything missing,
 * in another workspace, not yet copied, on a deleted message or with a key outside the workspace prefix is the same not-found.
 */
export async function findDownloadableAttachment(
  workspaceId: string,
  db: Database,
  actor: AttachmentActor,
  attachmentId: string
): Promise<DownloadableAttachment> {
  return db.transaction(async (tx) => {
    await authorizeInboxActor(workspaceId, tx, actor, 'inbox.read', { lock: false });
    const [row] = await tx
      .select({
        id: attachments.id,
        messageId: attachments.messageId,
        version: attachments.version,
        kind: attachments.kind,
        contentType: attachments.contentType,
        fileName: attachments.fileName,
        byteSize: attachments.byteSize,
        storagePath: attachments.storagePath,
      })
      .from(attachments)
      .innerJoin(
        messages,
        and(
          eq(messages.workspaceId, attachments.workspaceId),
          eq(messages.id, attachments.messageId)
        )
      )
      .where(
        and(
          eq(attachments.workspaceId, workspaceId),
          eq(attachments.id, attachmentId),
          eq(attachments.copyStatus, 'copied'),
          eq(messages.isDeleted, false)
        )
      )
      .limit(1);
    if (!row || !row.storagePath || !isWorkspaceStorageKey(row.storagePath, workspaceId)) {
      throw new AttachmentError('attachment_not_found');
    }
    return {
      id: row.id,
      messageId: row.messageId,
      version: row.version,
      kind: row.kind,
      contentType: row.contentType,
      fileName: row.fileName,
      byteSize: toSafeByteSize(row.byteSize),
      storagePath: row.storagePath,
    };
  }, SNAPSHOT);
}

/**
 * Reads the receipt of one upload reservation for the member who made it. A member who may reply (uploading is a reply action)
 * sees only their own reservation; another member's, another workspace's or an unknown id is the same not-found.
 */
export async function findUploadReceipt(
  workspaceId: string,
  db: Database,
  actor: AttachmentActor,
  uploadId: string,
  receiptOwnerReader?: AttachmentReceiptOwnerReader
): Promise<InboxAttachmentUploadReceipt> {
  return db.transaction(async (tx) => {
    await authorizeInboxActor(workspaceId, tx, actor, 'inbox.reply', { lock: false });
    const [row] = await tx
      .select({
        id: uploads.id,
        kind: uploads.kind,
        status: uploads.status,
        declaredContentType: uploads.declaredContentType,
        declaredByteSize: uploads.declaredByteSize,
        expiresAt: uploads.expiresAt,
        consumedMessageId: uploads.consumedMessageId,
      })
      .from(uploads)
      .where(
        and(
          eq(uploads.workspaceId, workspaceId),
          eq(uploads.id, uploadId),
          eq(uploads.memberId, actor.memberId)
        )
      )
      .limit(1);
    // The current member-to-user binding does not identify the historical reservation creator.
    if (!row || !receiptOwnerReader) throw new AttachmentError('attachment_not_found');
    let originalActor: string | null;
    try {
      originalActor = await receiptOwnerReader(tx, {
        workspaceId,
        uploadId: row.id,
        memberId: actor.memberId,
      });
    } catch {
      throw new AttachmentError('attachment_unavailable');
    }
    if (originalActor !== actor.actorUserId) throw new AttachmentError('attachment_not_found');
    const declaredByteSize = toSafeByteSize(row.declaredByteSize);
    if (declaredByteSize === null || declaredByteSize === 0) {
      throw new AttachmentError('attachment_not_found');
    }
    return {
      workspaceId,
      uploadId: row.id,
      kind: row.kind,
      status: row.status,
      declaredContentType: row.declaredContentType,
      declaredByteSize,
      expiresAt: row.expiresAt.toISOString(),
      consumed: row.status === 'consumed' || row.consumedMessageId !== null,
    };
  }, SNAPSHOT);
}
