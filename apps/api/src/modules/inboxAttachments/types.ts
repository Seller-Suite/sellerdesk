import type { Permission } from '@repo/contracts';
import type { Database } from '@repo/database';

import type { Transaction } from '../inbox/types';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../middleware/types';

/**
 * The private object store, as the attachment module sees it. It is provider-neutral and injected: no storage SDK, bucket,
 * endpoint or credential is imported here. Only the two operations the staged read and cleanup boundary needs exist; upload
 * issuance, byte inspection and promotion are deliberately not part of this port (see docs/unified-inbox/staged/attachments).
 */
export type AttachmentStorage = {
  /** Signs a short-lived GET URL for exactly one object key. The disposition is always `attachment`; inline display is not offered. */
  createDownloadUrl(input: {
    key: string;
    expiresInSeconds: number;
    /** Absolute maximum expiry, calculated before the signer awaits. */
    expiresNoLaterThan: Date;
    contentType: string | null;
    fileName: string | null;
    disposition: 'attachment';
    signal?: AbortSignal;
  }): Promise<{ url: string; expiresAt: Date }>;
  /** Removes one object. It resolves when the object is already absent, so a retried cleanup is safe. */
  delete(key: string, options?: { signal?: AbortSignal }): Promise<void>;
};

/**
 * The approved attachment policy, supplied by the host. Nothing here has a default: an absent or incomplete policy is refused
 * at construction, and a missing one (`null`) makes the download route answer 503 instead of guessing a value.
 */
export type AttachmentPolicy = {
  /** Lifetime of one signed download URL, in whole seconds. */
  downloadUrlTtlSeconds: number;
  /** One exact, approved HTTPS origin; no inferred storage provider or wildcard. */
  downloadUrlOrigin: string;
};

/** The session actor behind a request: the real user, the member it acts as and the permissions the request claimed. */
export type AttachmentActor = {
  memberId: string;
  actorUserId: string;
  permissions: Permission[];
};

/** The attachment row fields a download needs; the storage path is internal and never leaves the module. */
export type DownloadableAttachment = {
  id: string;
  messageId: string;
  version: number;
  kind: string;
  contentType: string | null;
  fileName: string | null;
  byteSize: number | null;
  storagePath: string;
};

/**
 * Future durable creation proof. Current upload rows lack historical actorUserId; never substitute the
 * membership's current user. The trusted implementation must read an immutable original actor in this snapshot.
 */
export type AttachmentReceiptOwnerReader = (
  tx: Transaction,
  scope: { workspaceId: string; uploadId: string; memberId: string }
) => Promise<string | null>;

/**
 * Future writer/storage coordination. The implementation must hold exclusive ownership of the exact upload
 * object until release after database commit, preventing any attachment reference, promotion or object replacement by all
 * writers. Missing proof means no deletion; the existing DB schema alone cannot guarantee cross-table exclusivity.
 */
export type AttachmentObjectScope = { workspaceId: string; uploadId: string; key: string };
export type AttachmentObjectOwnership = {
  acquireExclusiveUploadObject(
    scope: AttachmentObjectScope
  ): Promise<(AttachmentObjectScope & { release: () => Promise<void> }) | null>;
};

export type AttachmentDependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** The injected object store, or null when none is configured (downloads are then refused). */
  storage: AttachmentStorage | null;
  /** The approved policy as the host holds it, or null when none is approved (downloads are then refused). */
  policy: unknown;
  /** The clock; tests pin it. */
  now?: () => Date;
  /** Absent on the current model: receipt reads remain fail-closed until durable proof exists. */
  receiptOwnerReader?: AttachmentReceiptOwnerReader;
};

/** What one cleanup run did. It carries counts only, never a key, path or row content. */
export type AttachmentCleanupResult = {
  removed: number;
  failed: number;
  skipped: number;
  aborted: boolean;
};
