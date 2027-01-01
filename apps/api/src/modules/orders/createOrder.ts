import {
  FULFILMENT_ADDRESS_MESSAGES,
  isWorkspaceRole,
  permissionsForRole,
  WorkspaceStatus,
  calculateLineAmounts,
  fulfilmentMethodNeedsAddress,
  calculateOrderTotals,
  derivePaymentStatus,
  resolveFulfilmentMethod,
  resolveOrderCurrency,
  toPublicOrder,
  type CreateManualOrderInput,
  type LineAmountInput,
  operationRecoveryTokenSchema,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  customers,
  inboxContacts,
  inboxConversations,
  orderItems,
  orders,
  productVariants,
  products,
  workspaces,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  assertLegacyOperationKeyAvailable,
  lockOperationKey,
  OperationKeyAdmissionError,
  recoveryOperationKey,
  type LegacyOperationKeyMode,
} from '../operationRecovery/admission';
import { executeRegisteredOperation, OperationRecoveryError } from '../operationRecovery/service';

import { ORDER_MESSAGES } from './constants';
import { OrderRequestError } from './errors';
import type { CreateOrderRequest, CreateOrderResult } from './types';
import { hashOrderRequest, normalizeOrderInput, toOrderRecord, toValidationError } from './utils';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const actorId = z.uuid();

/** Validate the claimed actor shape without issuing SQL or revealing registry state. */
function assertCreateActorClaim(request: CreateOrderRequest) {
  const { workspaceId, memberId, userId, permissions } = request;
  if (
    ![workspaceId, memberId, userId].every((id) => actorId.safeParse(id).success) ||
    !permissions.includes('orders.create')
  )
    throw new OrderRequestError('forbidden');
}

/** Revalidates the exact session actor before any order or replay is read. Locks both the active
 * workspace and its membership for the transaction, so a deletion or membership removal/demotion
 * completed first is seen, and one started later waits. Claimed permissions can only narrow access. */
async function authorizeCreateActor(tx: Tx, request: CreateOrderRequest) {
  const { workspaceId, memberId, userId, permissions } = request;
  assertCreateActorClaim(request);
  const [actor] = await tx
    .select({ role: workspaceMembers.role, currency: workspaces.currency })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share', { of: [workspaceMembers, workspaces] });
  if (!actor || !isWorkspaceRole(actor.role)) throw new OrderRequestError('forbidden');
  const granted = permissionsForRole(actor.role).filter((permission) =>
    permissions.includes(permission)
  );
  if (
    !granted.includes('orders.create') ||
    (request.input.conversationId && !granted.includes('inbox.read'))
  )
    throw new OrderRequestError('forbidden');

  return { currency: actor.currency, mayOverridePrice: granted.includes('orders.priceOverride') };
}

/** Returns the order this key already created, or null; the same key with another request is a conflict. */
async function findReplay(
  tx: Tx,
  workspaceId: string,
  idempotencyKey: string,
  requestHash: string
): Promise<CreateOrderResult | null> {
  const [existing] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.idempotencyKey, idempotencyKey)));
  if (!existing) {
    return null;
  }
  if (existing.requestHash !== requestHash) {
    throw new OrderRequestError('idempotency_conflict');
  }
  await assertCustomer(tx, workspaceId, existing.customerId);
  if (existing.conversationId)
    await assertConversation(tx, workspaceId, existing.customerId, existing.conversationId);
  const items = await tx
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, existing.id)))
    .orderBy(asc(orderItems.position));
  return { order: toPublicOrder(toOrderRecord(existing, items)), replayed: true };
}

/** Fails closed unless the customer is in this workspace and not erased. */
async function assertCustomer(tx: Tx, workspaceId: string, customerId: string): Promise<void> {
  const [customer] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, workspaceId),
        eq(customers.id, customerId),
        isNull(customers.erasedAt)
      )
    )
    .for('share', { of: customers });
  if (!customer) {
    throw new OrderRequestError('validation_failed', {
      customerId: ORDER_MESSAGES.CUSTOMER_NOT_FOUND,
    });
  }
}

/** Fails closed unless the conversation is in this workspace and belongs to this customer. */
async function assertConversation(
  tx: Tx,
  workspaceId: string,
  customerId: string,
  conversationId: string
): Promise<void> {
  // Inbox receive resolves/updates a contact before locking its conversation. Follow that same
  // order instead of acquiring both locks through an unordered join, which can deadlock receipt processing.
  const [candidate] = await tx
    .select({ contactId: inboxConversations.contactId })
    .from(inboxConversations)
    .where(
      and(
        eq(inboxConversations.workspaceId, workspaceId),
        eq(inboxConversations.id, conversationId)
      )
    );
  if (!candidate) {
    throw new OrderRequestError('validation_failed', {
      conversationId: ORDER_MESSAGES.CONVERSATION_NOT_FOUND,
    });
  }
  const [contact] = await tx
    .select({ customerId: inboxContacts.customerId })
    .from(inboxContacts)
    .where(
      and(eq(inboxContacts.workspaceId, workspaceId), eq(inboxContacts.id, candidate.contactId))
    )
    .for('share', { of: inboxContacts });
  if (!contact || contact.customerId !== customerId) {
    throw new OrderRequestError('validation_failed', {
      conversationId: ORDER_MESSAGES.CONVERSATION_NOT_FOUND,
    });
  }
  const [conversation] = await tx
    .select({ id: inboxConversations.id })
    .from(inboxConversations)
    .where(
      and(
        eq(inboxConversations.workspaceId, workspaceId),
        eq(inboxConversations.id, conversationId),
        eq(inboxConversations.contactId, candidate.contactId)
      )
    )
    .for('share', { of: inboxConversations });
  if (!conversation) {
    throw new OrderRequestError('validation_failed', {
      conversationId: ORDER_MESSAGES.CONVERSATION_NOT_FOUND,
    });
  }
}

/** Loads the active variants of active products in this workspace, locked against change until commit. */
async function loadVariants(tx: Tx, workspaceId: string, variantIds: string[]) {
  const rows = await tx
    .select({
      id: productVariants.id,
      productName: products.name,
      label: productVariants.label,
      sku: productVariants.sku,
      salePriceMinor: productVariants.salePriceMinor,
      purchasePriceMinor: productVariants.purchasePriceMinor,
      taxBasisPoints: productVariants.taxBasisPoints,
    })
    .from(productVariants)
    .innerJoin(
      products,
      and(
        eq(products.workspaceId, productVariants.workspaceId),
        eq(products.id, productVariants.productId)
      )
    )
    .where(
      and(
        eq(productVariants.workspaceId, workspaceId),
        inArray(productVariants.id, variantIds),
        eq(productVariants.status, 'active'),
        eq(products.status, 'active')
      )
    )
    .orderBy(asc(productVariants.id))
    .for('share', { of: productVariants });
  return new Map(rows.map((row) => [row.id, row]));
}

/** Writes the order inside the open transaction: lock, replay check, validation, number, snapshots. */
async function createInTransaction(
  tx: Tx,
  request: CreateOrderRequest,
  input: CreateManualOrderInput,
  requestHash: string
): Promise<CreateOrderResult> {
  const { workspaceId, memberId, idempotencyKey } = request;
  const actor = await authorizeCreateActor(tx, request);
  // Postgres matches a uuid in any case, so the lock lowercases the workspace id; the key stays exact.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${workspaceId.toLowerCase()}:${idempotencyKey}`}, 0))`
  );
  const replay = await findReplay(tx, workspaceId, idempotencyKey, requestHash);
  if (replay) {
    return replay;
  }

  let currency;
  try {
    currency = resolveOrderCurrency(actor.currency, input.currency);
  } catch (error) {
    return toValidationError(error, 'currency');
  }
  await assertCustomer(tx, workspaceId, input.customerId);
  if (input.conversationId) {
    await assertConversation(tx, workspaceId, input.customerId, input.conversationId);
  }

  const variantIds = [...new Set(input.lines.map((line) => line.variantId))].sort();
  const variants = await loadVariants(tx, workspaceId, variantIds);
  const { mayOverridePrice } = actor;
  const lines = input.lines.map((line, index) => {
    const variant = variants.get(line.variantId);
    if (!variant) {
      throw new OrderRequestError('validation_failed', {
        [`lines.${index}.variantId`]: ORDER_MESSAGES.VARIANT_NOT_FOUND,
      });
    }
    const unitPriceMinor = line.unitPriceMinor ?? variant.salePriceMinor;
    // A changed price or any discount lowers what is charged, so both need the override permission.
    const changesPrice = unitPriceMinor !== variant.salePriceMinor || line.discountMinor > 0;
    if (changesPrice && !mayOverridePrice) {
      throw new OrderRequestError('forbidden');
    }
    const amountInput: LineAmountInput = {
      unitPriceMinor,
      quantity: line.quantity,
      discountMinor: line.discountMinor,
      taxBasisPoints: variant.taxBasisPoints,
    };
    try {
      return { variant, amountInput, amounts: calculateLineAmounts(amountInput) };
    } catch (error) {
      return toValidationError(error, `lines.${index}`);
    }
  });
  let totals;
  try {
    totals = calculateOrderTotals(
      lines.map((line) => line.amountInput),
      input.shippingMinor
    );
  } catch (error) {
    return toValidationError(error, 'totals');
  }

  const [sequenceRow] = await tx.execute<{ allocate_order_sequence: number }>(
    sql`select allocate_order_sequence(${workspaceId}::uuid)`
  );
  // The contract guarantees an address exactly for the methods that need one; pickup and counter store none.
  const address = input.shippingAddress;
  const fulfilmentMethod = resolveFulfilmentMethod(input);
  const [order] = await tx
    .insert(orders)
    .values({
      workspaceId,
      orderSequence: sequenceRow!.allocate_order_sequence,
      customerId: input.customerId,
      conversationId: input.conversationId ?? null,
      currency,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxMinor: totals.taxMinor,
      shippingMinor: totals.shippingMinor,
      totalMinor: totals.totalMinor,
      lineCount: lines.length,
      // The contract's status for an empty ledger: unpaid, or paid when the total is zero.
      paymentStatus: derivePaymentStatus(totals.totalMinor, []),
      fulfilmentMethod,
      shipRecipientName: address?.recipientName ?? null,
      shipPhone: address?.phone ?? null,
      shipLine1: address?.line1 ?? null,
      shipLine2: address?.line2 ?? null,
      shipCity: address?.city ?? null,
      shipState: address?.state ?? null,
      shipPostalCode: address?.postalCode ?? null,
      shipCountry: address?.country ?? null,
      notes: input.notes ?? null,
      createdByMemberId: memberId,
      idempotencyKey,
      requestHash,
    })
    .returning();
  const items = await tx
    .insert(orderItems)
    .values(
      lines.map(({ variant, amountInput, amounts }, index) => ({
        workspaceId,
        orderId: order!.id,
        position: index + 1,
        variantId: variant.id,
        productName: variant.productName,
        variantLabel: variant.label,
        sku: variant.sku,
        quantity: amountInput.quantity,
        unitPriceMinor: amountInput.unitPriceMinor,
        purchasePriceMinor: variant.purchasePriceMinor,
        taxBasisPoints: amountInput.taxBasisPoints,
        discountMinor: amounts.discountMinor,
        grossMinor: amounts.grossMinor,
        netMinor: amounts.netMinor,
        taxMinor: amounts.taxMinor,
        totalMinor: amounts.totalMinor,
      }))
    )
    .returning();
  items.sort((first, second) => first.position - second.position);
  return { order: toPublicOrder(toOrderRecord(order!, items)), replayed: false };
}

/** Refuses an address that does not match the method, so a caller that skipped route validation cannot store one. */
function assertAddressMatchesMethod(input: CreateManualOrderInput): void {
  const needsAddress = fulfilmentMethodNeedsAddress(resolveFulfilmentMethod(input));
  if (needsAddress && !input.shippingAddress) {
    throw new OrderRequestError('validation_failed', {
      shippingAddress: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED,
    });
  }
  if (!needsAddress && input.shippingAddress) {
    throw new OrderRequestError('validation_failed', {
      shippingAddress: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED,
    });
  }
}

/**
 * Creates a manual order in one transaction: the workspace comes from the validated membership, the
 * customer, conversation and variants must belong to it, and the server prices, taxes and numbers it.
 * Courier and local-delivery orders carry a shipping address snapshot; pickup and counter orders carry none.
 * The order starts new, unfulfilled and unpaid with no stock reserved; a retried key returns the
 * first order, and the same key with another request is refused.
 */
export async function createManualOrder(
  db: Database,
  request: CreateOrderRequest,
  options: Readonly<{ recovery: LegacyOperationKeyMode }> = { recovery: 'disabled' }
): Promise<CreateOrderResult> {
  const input = normalizeOrderInput(request.input);
  assertAddressMatchesMethod(input);
  const requestHash = hashOrderRequest(request.workspaceId, request.memberId, input);
  const writeLegacy = async (tx: Tx) => {
    try {
      // A recovery-shaped key acquires the common transaction lock first. Validate actor
      // shape before taking it, and authorize the real current actor before any registry read.
      // The guard re-enters our held two-integer lock. Non-recovery and disabled paths keep
      // their original order of actor, legacy advisory, replay and business reads.
      const operationId =
        options.recovery === 'recovery-aware'
          ? recoveryOperationKey(request.idempotencyKey)
          : undefined;
      if (operationId) {
        assertCreateActorClaim(request);
        await lockOperationKey(tx, request.workspaceId, operationId, 'wait');
        await authorizeCreateActor(tx, request);
      }
      await assertLegacyOperationKeyAvailable(tx, {
        mode: options.recovery,
        workspaceId: request.workspaceId,
        idempotencyKey: request.idempotencyKey,
      });
    } catch (error) {
      if (error instanceof OperationKeyAdmissionError)
        throw new OrderRequestError('idempotency_conflict');
      throw error;
    }
    return createInTransaction(tx, request, input, requestHash);
  };
  // Default disabled mode keeps the existing transaction options and adds no SQL.
  return options.recovery === 'disabled'
    ? db.transaction(writeLegacy)
    : db.transaction(writeLegacy, { isolationLevel: 'read committed' });
}

/**
 * Staged registered manual/chat order writer. The recovery service binds the exact active actor,
 * canonical request hash and operation ID and verifies the durable legacy order row before
 * committing its receipt in the same transaction. No mounted route is introduced here.
 * Every concrete legacy writer must adopt common admission before activation.
 */
export async function createRegisteredManualOrder(
  db: Database,
  request: CreateOrderRequest,
  token: OperationRecoveryToken
): Promise<CreateOrderResult> {
  const parsed = operationRecoveryTokenSchema.parse(token);
  if (request.idempotencyKey !== parsed.operationId) throw new OperationRecoveryError('invalid');
  const input = normalizeOrderInput(request.input);
  assertAddressMatchesMethod(input);
  const requestHash = hashOrderRequest(request.workspaceId, request.memberId, input);
  const actor = {
    workspaceId: request.workspaceId,
    memberId: request.memberId,
    userId: request.userId,
    permissions: request.permissions,
  };
  return executeRegisteredOperation(
    db,
    actor,
    'manual_order_create',
    parsed,
    requestHash,
    async (tx, operationId) => {
      const result = await createInTransaction(
        tx,
        { ...request, idempotencyKey: operationId },
        input,
        requestHash
      );
      // A registered write must be new; no existing legacy receipt is adoptable.
      if (result.replayed) throw new OperationRecoveryError('unavailable');
      return result;
    }
  );
}
