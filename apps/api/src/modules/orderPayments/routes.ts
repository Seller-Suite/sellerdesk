import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  OrderDomainError,
  recordLedgerEntryInputSchema,
  type Permission,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import { Hono } from 'hono';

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
import { LEDGER_ENTRY_PERMISSIONS, LEDGER_MESSAGES, LEDGER_ROUTE_SEGMENTS } from './constants';
import { LedgerRequestError } from './errors';
import type { LedgerRecorder } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  recordLedgerEntry: LedgerRecorder;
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
 * Mounts the authenticated, workspace-scoped manual payment and refund endpoints under an order. They
 * answer 503 until the order-write gate is on, before the body is read or any query runs.
 */
export function createOrderPaymentRoutes({
  getSessionUser,
  findMembership,
  recordLedgerEntry,
  writesEnabled,
}: Dependencies) {
  const router = new Hono<WorkspaceContext>()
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
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership));

  /** Registers one POST endpoint whose path fixes the entry kind, and with it the required permission. */
  function mount(segment: string, kind: RecordLedgerEntryInput['kind']) {
    const permission: Permission = LEDGER_ENTRY_PERMISSIONS[kind];
    router.post(
      `/${segment}`,
      requirePermission(permission),
      async (c, next) => {
        // Refuse before reading the body or touching the database while order writes are gated off.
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
      },
      requireJsonBody,
      zValidator('json', ledgerBodySchema, (result, c) => {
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
          workspaceId,
          memberId,
          permissions,
          orderId: c.req.param('orderId'),
          idempotencyKey,
          input: { ...c.req.valid('json'), kind },
        });
        return c.json({ entry: result.entry, ledger: result.ledger }, result.replayed ? 200 : 201);
      }
    );
  }

  mount(LEDGER_ROUTE_SEGMENTS.PAYMENTS, 'payment');
  mount(LEDGER_ROUTE_SEGMENTS.REFUNDS, 'refund');
  return router;
}
