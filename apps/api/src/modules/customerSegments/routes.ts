import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CUSTOMER_SEGMENT_ROUTE,
  CUSTOMER_SEGMENT_SEARCH_PATH,
  CUSTOMER_SEGMENT_TAGS_PATH,
  customerSegmentSearchBodySchema,
  customerSegmentTagsBodySchema,
} from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import {
  CUSTOMER_SEGMENT_MAX_BODY_BYTES,
  CUSTOMER_SEGMENT_MESSAGE,
  CUSTOMER_SEGMENT_READ_PERMISSION,
} from './constants';
import { CustomerSegmentError } from './errors';
import type { CustomerSegmentSearcher, CustomerSegmentTagsLister } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  listTags: CustomerSegmentTagsLister;
  searchSegment: CustomerSegmentSearcher;
};

/** Mounts the read-only segmentation routes; every route is a POST read, there is no write route, and nothing is cacheable. */
export function createCustomerSegmentRoutes({
  getSessionUser,
  findMembership,
  listTags,
  searchSegment,
}: Dependencies) {
  // Both private reads require a validated JSON body, including the expected current membership.
  const requireJsonContentType = async (
    c: Parameters<typeof jsonError>[0],
    next: () => Promise<void>
  ) => {
    if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
      return jsonError(c, 400, API_ERROR_CODES.MALFORMED_REQUEST, AUTH_MESSAGES.MALFORMED_REQUEST);
    }
    await next();
    return undefined;
  };
  // Caps the body and answers an oversized one with a typed 413 instead of leaving it to an app-level handler.
  const tooLargeGuard = bodyLimit({
    maxSize: CUSTOMER_SEGMENT_MAX_BODY_BYTES,
    onError: (c) =>
      jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, CUSTOMER_SEGMENT_MESSAGE.tooLarge),
  });
  // Answers a body that fails its schema with the same typed 422 the service errors use.
  const invalidBody = (result: { success: boolean }, c: Parameters<typeof jsonError>[0]) =>
    result.success
      ? undefined
      : jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, CUSTOMER_SEGMENT_MESSAGE.invalid);

  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${CUSTOMER_SEGMENT_ROUTE}`)
    .onError((error, c) => {
      if (!(error instanceof CustomerSegmentError)) throw error;
      if (error.kind === 'forbidden') {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_SEGMENT_MESSAGE.forbidden);
      }
      if (error.kind === 'not_found') {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, CUSTOMER_SEGMENT_MESSAGE.tagNotFound);
      }
      return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, CUSTOMER_SEGMENT_MESSAGE.invalid);
    })
    .use(
      '*',
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        // Tag ids, search text and cursors belong in the body; any query string is refused unread.
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_SEGMENT_MESSAGE.invalid
          );
        }
        await next();
        return undefined;
      },
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission(CUSTOMER_SEGMENT_READ_PERMISSION)
    )
    .post(
      `/${CUSTOMER_SEGMENT_TAGS_PATH}`,
      requireJsonContentType,
      tooLargeGuard,
      requireJsonBody,
      zValidator('json', customerSegmentTagsBodySchema, invalidBody),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const body = c.req.valid('json');
        // The claim is only a constraint: authentication and middleware still own the actual actor.
        if (body.expectedMemberId.toLowerCase() !== memberId.toLowerCase())
          throw new CustomerSegmentError('forbidden');
        return c.json(
          await listTags({
            workspaceId,
            memberId,
            userId: c.get('user').id,
            permissions,
            body,
          })
        );
      }
    )
    .post(
      `/${CUSTOMER_SEGMENT_SEARCH_PATH}`,
      requireJsonContentType,
      tooLargeGuard,
      requireJsonBody,
      zValidator('json', customerSegmentSearchBodySchema, invalidBody),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const body = c.req.valid('json');
        // The claim is only a constraint: authentication and middleware still own the actual actor.
        if (body.expectedMemberId.toLowerCase() !== memberId.toLowerCase())
          throw new CustomerSegmentError('forbidden');
        return c.json(
          await searchSegment({
            workspaceId,
            memberId,
            userId: c.get('user').id,
            permissions,
            body,
          })
        );
      }
    );
}
