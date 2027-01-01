import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CUSTOMER_PROFILE_EDIT_MAX_BODY_BYTES,
  CUSTOMER_PROFILE_VERSION_CONFLICT,
  customerProfileEditRequestSchema,
  customerProfileReadRequestSchema,
  isWorkspaceRole,
  roleHasPermission,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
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
import type { CustomerProfileEditCommand, CustomerProfileEditResult } from './customerProfileEdit';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readProfile: (command: CustomerProfileEditCommand) => Promise<CustomerProfileEditResult>;
  updateProfile: (command: CustomerProfileEditCommand) => Promise<CustomerProfileEditResult>;
  /** Staged only; ordinary createApp never mounts it. */
  writesEnabled?: boolean;
};

/** Staged PATCH of two seller-owned profile fields, disabled by default. */
export function createCustomerProfileEditRoutes({
  getSessionUser,
  findMembership,
  updateProfile,
  readProfile,
  writesEnabled = false,
}: Dependencies) {
  // Both edit and recovery require the current actor, not body assertions alone.
  async function revalidate(c: Context<WorkspaceContext>, command: CustomerProfileEditCommand) {
    const member = await findMembership(command.workspaceId, command.userId);
    const session = await getSessionUser(c.req.raw.headers);
    if (session?.id !== command.userId)
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    if (member?.memberId !== command.memberId)
      return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Customer not found.');
    if (
      !isWorkspaceRole(member.role) ||
      !roleHasPermission(member.role, 'inbox.read') ||
      !roleHasPermission(member.role, 'customers.write')
    )
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    return undefined;
  }
  function resultResponse(c: Context<WorkspaceContext>, result: CustomerProfileEditResult) {
    switch (result.status) {
      case 'ok':
        return c.json(result.profile, 200);
      case 'forbidden':
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
      case 'not_found':
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Customer not found.');
      case 'invalid':
        return jsonError(
          c,
          422,
          API_ERROR_CODES.VALIDATION_FAILED,
          'Invalid customer profile fields.'
        );
      case 'conflict':
        return c.json(
          {
            error: {
              code: CUSTOMER_PROFILE_VERSION_CONFLICT,
              message: 'Customer changed. Reload before editing.',
            },
          },
          409
        );
    }
  }
  const authenticate = requireAuth(getSessionUser);
  const membership = requireWorkspace(findMembership);
  const canRead = requirePermission('inbox.read');
  const canWrite = requirePermission('customers.write');
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox/customers`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error instanceof HTTPException)
        return c.json({ error: { code: 'http_error', message: 'Request failed.' } }, error.status);
      return jsonError(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Something went wrong.');
    })
    .patch(
      '/:customerId',
      authenticate,
      membership,
      canRead,
      canWrite,
      async (c, next) => {
        c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
        if (!writesEnabled)
          return jsonError(
            c,
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE,
            'Customer edits are unavailable.'
          );
        if (
          new URL(c.req.url).search ||
          c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        ) {
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        }
        return next();
      },
      bodyLimit({
        maxSize: CUSTOMER_PROFILE_EDIT_MAX_BODY_BYTES,
        onError: (c) =>
          jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
      }),
      requireJsonBody,
      zValidator('json', customerProfileEditRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Invalid customer profile fields.'
          );
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const customerId = z.uuid().safeParse(c.req.param('customerId'));
        const input = c.req.valid('json');
        if (
          !customerId.success ||
          input.expectedMemberId !== memberId ||
          input.expectedUserId !== c.get('user').id
        )
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Customer not found.');
        const command = {
          workspaceId,
          customerId: customerId.data,
          memberId,
          userId: c.get('user').id,
          permissions,
          input,
        };
        const refusedBefore = await revalidate(c, command);
        if (refusedBefore) return refusedBefore;
        const result = await updateProfile(command);
        if (result.status !== 'ok') return resultResponse(c, result);
        const recovery = await readProfile({
          ...command,
          input: {
            expectedMemberId: command.memberId,
            expectedUserId: command.userId,
          },
        });
        if (recovery.status !== 'ok') return resultResponse(c, recovery);
        const refusedAfter = await revalidate(c, command);
        return refusedAfter ?? resultResponse(c, result);
      }
    )
    .post(
      '/:customerId/profile/actor-bound',
      authenticate,
      membership,
      canRead,
      canWrite,
      async (c, next) => {
        c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
        if (
          new URL(c.req.url).search ||
          c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        )
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        await next();
        return undefined;
      },
      bodyLimit({ maxSize: CUSTOMER_PROFILE_EDIT_MAX_BODY_BYTES }),
      requireJsonBody,
      zValidator('json', customerProfileReadRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Invalid customer profile request.'
          );
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const customerId = z.uuid().safeParse(c.req.param('customerId'));
        const input = c.req.valid('json');
        const userId = c.get('user').id;
        if (
          !customerId.success ||
          input.expectedMemberId !== memberId ||
          input.expectedUserId !== userId
        )
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Customer not found.');
        const command = {
          workspaceId,
          customerId: customerId.data,
          memberId,
          userId,
          permissions,
          input,
        };
        const result = await readProfile(command);
        if (result.status !== 'ok') return resultResponse(c, result);
        const latest = await readProfile(command);
        if (latest.status !== 'ok') return resultResponse(c, latest);
        const refusedAfter = await revalidate(c, command);
        return refusedAfter ?? resultResponse(c, latest);
      }
    );
}
