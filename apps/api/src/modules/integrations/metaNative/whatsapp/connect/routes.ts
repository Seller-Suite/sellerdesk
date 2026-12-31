import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CONNECT_TICKET_PATTERN,
  channelDisconnectResultSchema,
  connectAttemptStatusSchema,
  whatsappConnectCompleteInputSchema,
  whatsappConnectCompleteResultSchema,
  whatsappConnectStartInputSchema,
  whatsappConnectStartResultSchema,
} from '@repo/contracts';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';

import { PRIVATE_CACHE_CONTROL } from '../../../../../middleware/constants';
import { requireAuth } from '../../../../../middleware/requireAuth';
import { requireJsonBody } from '../../../../../middleware/requireJsonBody';
import { requirePermission } from '../../../../../middleware/requirePermission';
import { requireWorkspace } from '../../../../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../../../../middleware/types';
import { jsonError } from '../../../../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../../../../workspaces/constants';
import { disconnectWhatsAppChannel } from './disconnect';
import { ChannelNotFoundError, ConnectAttemptInvalidError } from './errors';
import { completeWhatsAppConnect, readConnectAttempt, startWhatsAppConnect } from './service';
import type { WhatsAppConnectDependencies } from './types';
import { createConnectUrlBuilder } from './urls';

type Dependencies = WhatsAppConnectDependencies & {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
};

const INBOX_PATH = `${WORKSPACES_BASE_PATH}/:workspaceId/inbox`;
// Every route lives under the WhatsApp namespace, so none of them shadows a generic channel route a future Instagram owner may add.
const WHATSAPP_CHANNELS_PATH = `${INBOX_PATH}/channels/whatsapp`;

/** Marks every response of a route, including denials and errors raised after it, as private and uncacheable. */
const privateNoStore: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
  await next();
  c.res.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL);
};

/** Maps a failed input check to the generic 422 the inbox routes use. */
function validate(result: { success: boolean }) {
  if (!result.success) throw new Error('validation_failed');
}

/**
 * WhatsApp connect routes. Middleware is attached per route, never with a wildcard, so the
 * ticket-authenticated `complete` route stays reachable without a session. Mount this router before
 * the inbox router, whose wildcard session check covers the same path prefix. All paths sit under
 * `/inbox/channels/whatsapp/`, so the generic channel routes keep their own behaviour.
 * Synthetic gateway only: it must not be mounted with a real provider gateway until an authoritative provider
 * readback exists to resolve an `unknown` attempt, because nothing here can.
 */
export function createWhatsAppConnectRoutes({
  getSessionUser,
  findMembership,
  ...connect
}: Dependencies) {
  const urls = createConnectUrlBuilder(connect);
  const deps = { ...connect, urls };
  const authenticate = [requireAuth(getSessionUser), requireWorkspace(findMembership)] as const;
  const manageChannels = requirePermission('channels.manage');

  return new Hono<WorkspaceContext>()
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      switch (error.message) {
        case 'connect_attempt_invalid':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.CONNECT_ATTEMPT_INVALID,
            'This setup link is no longer valid.'
          );
        case 'connect_attempt_unresolved':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.UNKNOWN_OUTCOME,
            'An earlier WhatsApp connection attempt has no confirmed outcome yet.'
          );
        case 'forbidden':
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, 'You cannot do this.');
        case 'channel_not_found':
          return jsonError(c, 404, API_ERROR_CODES.CHANNEL_NOT_FOUND, 'Channel not found.');
        case 'not_found':
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Not found.');
        case 'validation_failed':
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        default:
          throw error;
      }
    })
    .post(
      `${WHATSAPP_CHANNELS_PATH}/connect`,
      privateNoStore,
      ...authenticate,
      manageChannels,
      requireJsonBody,
      zValidator('json', whatsappConnectStartInputSchema, validate),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const result = await startWhatsAppConnect(deps, {
          workspaceId,
          memberId,
          actorUserId: c.get('user').id,
          input: c.req.valid('json'),
        });
        return c.json(whatsappConnectStartResultSchema.parse(result), 201);
      }
    )
    .post(`${WHATSAPP_CHANNELS_PATH}/complete`, privateNoStore, requireJsonBody, async (c) => {
      // The ticket is the only credential: no session, and no hint about which check failed.
      const workspaceId = c.req.param('workspaceId');
      const body: unknown = await c.req.json();
      const ticket = (body as { ticket?: unknown } | null)?.ticket;
      if (
        !z.uuid().safeParse(workspaceId).success ||
        typeof ticket !== 'string' ||
        !CONNECT_TICKET_PATTERN.test(ticket)
      ) {
        throw new ConnectAttemptInvalidError();
      }
      const input = whatsappConnectCompleteInputSchema.safeParse(body);
      if (!input.success) throw new Error('validation_failed');
      const result = await completeWhatsAppConnect(deps, { workspaceId, input: input.data });
      return c.json(whatsappConnectCompleteResultSchema.parse(result), 200);
    })
    .get(
      `${WHATSAPP_CHANNELS_PATH}/connect/:attemptId`,
      privateNoStore,
      ...authenticate,
      manageChannels,
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const attemptId = c.req.param('attemptId');
        if (!z.uuid().safeParse(attemptId).success) throw new Error('not_found');
        const attempt = await readConnectAttempt(deps, {
          workspaceId,
          memberId,
          actorUserId: c.get('user').id,
          attemptId,
        });
        return c.json(connectAttemptStatusSchema.parse(attempt));
      }
    )
    .delete(
      `${WHATSAPP_CHANNELS_PATH}/:channelId`,
      privateNoStore,
      ...authenticate,
      manageChannels,
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const channelId = c.req.param('channelId');
        if (!z.uuid().safeParse(channelId).success) throw new ChannelNotFoundError();
        // Only WhatsApp channels belong to this adapter; another channel type is reported as not found.
        await disconnectWhatsAppChannel(deps, {
          workspaceId,
          memberId,
          actorUserId: c.get('user').id,
          channelId,
        });
        return c.json(channelDisconnectResultSchema.parse({ channelId, status: 'disconnected' }));
      }
    );
}
