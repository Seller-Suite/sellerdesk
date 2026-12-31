import {
  inboxAttachmentUploads as uploads,
  inboxMessageAttachments as attachments,
  type Database,
} from '@repo/database';
import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm';

import { CLEANABLE_UPLOAD_STATUSES } from './constants';
import type {
  AttachmentCleanupResult,
  AttachmentObjectOwnership,
  AttachmentStorage,
} from './types';
import { isWorkspaceStorageKey } from './utils';

/**
 * Only expired, unconsumed upload rows are eligible. Existing tables have separate key uniqueness,
 * so no object can be deleted without a future exclusive ownership lease shared by ALL writers.
 * The lease names this exact upload/key and outlives the row lock, object delete and DB commit.
 * Missing proof is a safe skip; no retention period or cleanup activation is enacted here.
 */
export async function cleanupExpiredUploads({
  db,
  storage,
  now,
  batchSize,
  objectOwnership,
  signal,
}: {
  db: Database;
  storage: AttachmentStorage;
  now: Date;
  batchSize: number;
  objectOwnership?: AttachmentObjectOwnership;
  signal?: AbortSignal;
}): Promise<AttachmentCleanupResult> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error('batch_size_invalid');
  const statuses = [...CLEANABLE_UPLOAD_STATUSES];
  const eligible = and(
    inArray(uploads.status, statuses),
    isNull(uploads.consumedMessageId),
    lte(uploads.expiresAt, now)
  );
  const candidates = await db
    .select({ uploadId: uploads.id, workspaceId: uploads.workspaceId, key: uploads.storagePath })
    .from(uploads)
    .where(eligible)
    .orderBy(asc(uploads.expiresAt), asc(uploads.id))
    .limit(batchSize);
  const result: AttachmentCleanupResult = { removed: 0, failed: 0, skipped: 0, aborted: false };
  for (const candidate of candidates) {
    if (signal?.aborted) {
      result.aborted = true;
      break;
    }
    if (!isWorkspaceStorageKey(candidate.key, candidate.workspaceId)) {
      result.failed += 1;
      continue;
    }
    if (!objectOwnership) {
      result.skipped += 1;
      continue;
    }
    let lease: Awaited<ReturnType<AttachmentObjectOwnership['acquireExclusiveUploadObject']>>;
    try {
      lease = await objectOwnership.acquireExclusiveUploadObject({ ...candidate });
    } catch {
      result.failed += 1;
      continue;
    }
    if (!lease) {
      result.skipped += 1;
      continue;
    }
    try {
      if (
        lease.workspaceId !== candidate.workspaceId ||
        lease.uploadId !== candidate.uploadId ||
        lease.key !== candidate.key ||
        signal?.aborted
      ) {
        result.skipped += 1;
        continue;
      }
      const removed = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ key: uploads.storagePath })
          .from(uploads)
          .where(
            and(
              eq(uploads.id, candidate.uploadId),
              eq(uploads.workspaceId, candidate.workspaceId),
              eligible
            )
          )
          .for('update', { skipLocked: true });
        if (!row || row.key !== candidate.key) {
          result.skipped += 1;
          return;
        }
        // Even a claimed exclusive upload must not already be referenced by ANY message attachment.
        const [shared] = await tx
          .select({ id: attachments.id })
          .from(attachments)
          .where(eq(attachments.storagePath, candidate.key))
          .limit(1);
        if (shared || signal?.aborted) {
          result.skipped += 1;
          return;
        }
        // Object delete is idempotent; if the DB commit fails the same key remains safe for explicit retry.
        await storage.delete(candidate.key, { signal });
        const removedRows = await tx
          .delete(uploads)
          .where(
            and(
              eq(uploads.id, candidate.uploadId),
              eq(uploads.workspaceId, candidate.workspaceId),
              eligible
            )
          )
          .returning({ id: uploads.id });
        if (removedRows.length !== 1) throw new Error('attachment_cleanup_row_retired');
        return true;
      });
      if (removed) result.removed += 1;
    } catch {
      result.failed += 1;
    } finally {
      try {
        await lease.release();
      } catch {
        result.failed += 1;
      }
    }
  }
  if (signal?.aborted) result.aborted = true;
  return result;
}
