import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  OrderDomainError,
  paymentHistoryQuerySchema,
  recordLedgerEntryInputSchema,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';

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
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import {
  LEDGER_ENTRY_PERMISSIONS,
  LEDGER_MESSAGES,
  LEDGER_ROUTE_SEGMENTS,
  UUID_PATTERN,
} from './constants';
import { LedgerRequestError } from './errors';
import type { LedgerRecorder, PaymentHistoryActorCapture, PaymentHistoryReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  recordLedgerEntry: LedgerRecorder;
  readPaymentHistory: PaymentHistoryReader;
  /** Required for history reads; absent compositions cannot release a page. */
  captureHistoryActor?: PaymentHistoryActorCapture;
  /** The order-write rollout gate (ORDERS_CREATE_ENABLED): while off, nothing is written. */
  writesEnabled: boolean;
};

/** The body of a payment or refund: the contract's strict schema without `kind`, which only the path sets. */
const ledgerBodySchema = recordLedgerEntryInputSchema.omit({ kind: true });

/** Maps a pure payment-rule failure to field errors; other domain errors are not request mistakes and propagate. */
function toDomainFieldErrors(error: OrderDomainError): Record<string, string> | null {
  if (error.code === 'OVERPAYMENT' || error.code === 'REFUND_EXCEEDS_PAID') {
    return { amountMinor: error.message };
  }
  return null;
}

/**
 * Mounts authenticated payment history, payment and refund endpoints under an order. Only writes
 * answer 503 until the order-write gate is on, before the body is read or any query runs.
 */
export function createOrderPaymentRoutes({
  getSessionUser,
  findMembership,
  recordLedgerEntry,
  readPaymentHistory,
  captureHistoryActor,
  writesEnabled,
}: Dependencies) {
  // Refuses before reading the body or touching the database while order writes are gated off.
  const requireWritesEnabled = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (!writesEnabled) {
      return jsonError(
        c,
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE,
        LEDGER_MESSAGES.RECORDING_DISABLED
      );
    }
    await next();
    return undefined;
  });

  /** Records one entry of the given kind for the validated session, answering 201 for a new entry and 200 for a replay. */
  async function recordEntry(
    c: Context<WorkspaceContext>,
    kind: RecordLedgerEntryInput['kind'],
    orderId: string,
    body: Omit<RecordLedgerEntryInput, 'kind'>
  ) {
    const idempotencyKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
    if (idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        LEDGER_MESSAGES.VALIDATION_FAILED,
        { [IDEMPOTENCY_KEY_HEADER]: LEDGER_MESSAGES.IDEMPOTENCY_KEY_REQUIRED }
      );
    }
    // Tenant, actor and permissions come from the validated session; the order id is the only path input.
    const { workspaceId, memberId, permissions } = c.get('workspace');
    const result = await recordLedgerEntry({
      userId: c.get('user').id,
      workspaceId,
      memberId,
      permissions,
      orderId,
      idempotencyKey,
      input: { ...body, kind },
    });
    return c.json({ entry: result.entry, ledger: result.ledger }, result.replayed ? 200 : 201);
  }

  /** Answers the 422 for a body that fails the ledger schema, naming each field. */
  function ledgerBodyValidator() {
    return zValidator('json', ledgerBodySchema, (result, c) => {
      if (!result.success) {
        return jsonError(
          c,
          422,
          API_ERROR_CODES.VALIDATION_FAILED,
          LEDGER_MESSAGES.VALIDATION_FAILED,
          toFieldMessages(result.error.issues)
        );
      }
      return undefined;
    });
  }

  return (
    new Hono<WorkspaceContext>()
      .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${LEDGER_ROUTE_SEGMENTS.ORDERS}/:orderId`)
      .onError((error, c) => {
        if (error instanceof OrderDomainError) {
          const fields = toDomainFieldErrors(error);
          if (!fields) {
            throw error;
          }
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            LEDGER_MESSAGES.VALIDATION_FAILED,
            fields
          );
        }
        if (!(error instanceof LedgerRequestError)) {
          throw error;
        }
        switch (error.kind) {
          case 'forbidden':
            return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, LEDGER_MESSAGES.FORBIDDEN);
          case 'not_found':
            return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, LEDGER_MESSAGES.ORDER_NOT_FOUND);
          case 'idempotency_conflict':
            return jsonError(
              c,
              409,
              API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
              LEDGER_MESSAGES.IDEMPOTENCY_CONFLICT
            );
          case 'validation_failed':
          case 'order_terminal':
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              LEDGER_MESSAGES.VALIDATION_FAILED,
              error.fields
            );
        }
      })
      .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
      .get(
        '/payment-history',
        requirePermission('orders.read'),
        async (c, next) => {
          c.header('Cache-Control', 'private, no-store');
          await next();
        },
        zValidator('query', paymentHistoryQuerySchema, (result, c) => {
          if (!result.success) {
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              LEDGER_MESSAGES.VALIDATION_FAILED,
              toFieldMessages(result.error.issues)
            );
          }
          return undefined;
        }),
        async (c) => {
          const orderId = c.req.param('orderId');
          if (!UUID_PATTERN.test(orderId)) {
            return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, LEDGER_MESSAGES.ORDER_NOT_FOUND);
          }
          const { workspaceId, memberId, role, permissions } = c.get('workspace');
          const userId = c.get('user').id;
          const actor = await captureHistoryActor?.(c.req.raw.headers, userId);
          if (!actor)
            return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
          const history = await readPaymentHistory({
            userId,
            workspaceId,
            memberId,
            permissions,
            orderId: orderId.toLowerCase(),
            query: c.req.valid('query'),
          });
          // The final proof is a single current snapshot of the exact signed session and workspace
          // actor. No independent awaited authentication or membership reads follow it.
          const result = await actor.verify({ workspaceId, memberId, role });
          if (result === 'no_session')
            return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
          if (result === 'no_member')
            return jsonError(
              c,
              404,
              API_ERROR_CODES.WORKSPACE_NOT_FOUND,
              AUTH_MESSAGES.WORKSPACE_NOT_FOUND
            );
          if (result !== 'active')
            return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, LEDGER_MESSAGES.FORBIDDEN);
          return c.json(history);
        }
      )
      // Each path is written as a literal, so the typed client sees the route; the permission is the kind's.
      .post(
        '/payments',
        requirePermission(LEDGER_ENTRY_PERMISSIONS.payment),
        requireWritesEnabled,
        requireJsonBody,
        ledgerBodyValidator(),
        (c) => recordEntry(c, 'payment', c.req.param('orderId'), c.req.valid('json'))
      )
      .post(
        '/refunds',
        requirePermission(LEDGER_ENTRY_PERMISSIONS.refund),
        requireWritesEnabled,
        requireJsonBody,
        ledgerBodyValidator(),
        (c) => recordEntry(c, 'refund', c.req.param('orderId'), c.req.valid('json'))
      )
  );
}
