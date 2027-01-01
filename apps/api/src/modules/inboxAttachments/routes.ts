import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  inboxAttachmentDownloadUrlSchema,
  inboxAttachmentIdParamSchema,
  inboxAttachmentUploadIdParamSchema,
  inboxAttachmentUploadReceiptSchema,
} from '@repo/contracts';
import { Hono, type MiddlewareHandler } from 'hono';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { ATTACHMENT_MESSAGES } from './constants';
import { issueAttachmentDownloadUrl } from './downloadUrl';
import { AttachmentError } from './errors';
import { findUploadReceipt } from './queries';
import type { AttachmentDependencies } from './types';
import { parseAttachmentPolicy } from './utils';

// Marks every answer, refusals included, as private and uncacheable before authentication runs, and again once it has run.
const noStore: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
  await next();
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
};

// Any input mistake is the same generic 422; the cause is never echoed.
function rejectInvalidParam(result: { success: boolean }) {
  if (!result.success) throw new Error('validation_failed');
}

/**
 * The staged private attachment routes under `/api/workspaces/:workspaceId/inbox/attachments`: a signed download URL for one
 * copied attachment (`inbox.read`) and the receipt of one's own upload reservation (`inbox.reply`). It issues no upload
 * reservation and validates no bytes. A policy that is present but incomplete throws here, at construction; an absent policy
 * or store (`null`) leaves the receipt readable and makes the download answer 503. Mount it only through the staged host patch.
 */
export function createInboxAttachmentRoutes({
  db,
  getSessionUser,
  findMembership,
  storage,
  policy,
  now = () => new Date(),
  receiptOwnerReader,
}: AttachmentDependencies) {
  // The original request's headers are re-read after every asynchronous authority snapshot.
  // No independent session lookup may replace the original actor or infer it from current membership.
  const stillOriginalActor = async (headers: Headers, originalUserId: string) => {
    try {
      return (await getSessionUser(headers))?.id === originalUserId;
    } catch {
      throw new AttachmentError('attachment_unavailable');
    }
  };
  const approvedPolicy =
    policy === null || policy === undefined ? null : parseAttachmentPolicy(policy);
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error instanceof AttachmentError) {
        return error.code === 'attachment_not_found'
          ? jsonError(c, 404, API_ERROR_CODES.ATTACHMENT_NOT_FOUND, ATTACHMENT_MESSAGES.NOT_FOUND)
          : jsonError(c, 503, API_ERROR_CODES.SERVICE_UNAVAILABLE, ATTACHMENT_MESSAGES.UNAVAILABLE);
      }
      switch (error.message) {
        case 'unauthorized':
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        case 'forbidden':
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        case 'workspace_not_found':
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        case 'validation_failed':
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ATTACHMENT_MESSAGES.CHECK_REQUEST
          );
        default:
          throw error;
      }
    })
    .get(
      '/attachments/uploads/:uploadId',
      noStore,
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.reply'),
      zValidator('param', inboxAttachmentUploadIdParamSchema, rejectInvalidParam),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const { uploadId } = c.req.valid('param');
        const actorUserId = c.get('user').id;
        const receipt = await findUploadReceipt(
          workspaceId,
          db,
          { memberId, actorUserId, permissions },
          uploadId,
          receiptOwnerReader
        );
        if (!(await stillOriginalActor(c.req.raw.headers, actorUserId)))
          throw new Error('unauthorized');
        if (c.req.raw.signal.aborted) throw new AttachmentError('attachment_unavailable');
        const parsed = inboxAttachmentUploadReceiptSchema.safeParse(receipt);
        if (!parsed.success) throw new AttachmentError('attachment_unavailable');
        return c.json(parsed.data);
      }
    )
    .get(
      '/attachments/:attachmentId/url',
      noStore,
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      zValidator('param', inboxAttachmentIdParamSchema, rejectInvalidParam),
      async (c) => {
        // Without an injected store and an approved policy nothing is signed; the refusal is the same for every caller.
        if (!storage || !approvedPolicy) throw new AttachmentError('attachment_unavailable');
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const { attachmentId } = c.req.valid('param');
        const actorUserId = c.get('user').id;
        const download = await issueAttachmentDownloadUrl({
          workspaceId,
          attachmentId,
          db,
          storage,
          policy: approvedPolicy,
          actor: { memberId, actorUserId, permissions },
          now,
          recheckSessionActor: () => stillOriginalActor(c.req.raw.headers, actorUserId),
          signal: c.req.raw.signal,
        });
        return c.json(inboxAttachmentDownloadUrlSchema.parse(download));
      }
    );
}

/** The route type the typed client imports; it never loads server startup code at runtime. */
export type InboxAttachmentsAppType = ReturnType<typeof createInboxAttachmentRoutes>;
