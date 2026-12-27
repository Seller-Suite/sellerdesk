import { z } from 'zod';
import { MAX_MINOR_UNITS } from './constants';
import { OrderDomainError } from './errors';
import { orderQuantitySchema } from './money';
import type { StockMovement, StockMovementKind } from './types';

/** Stock for one variant: on hand is physical, reserved is promised to orders, available is the rest. */
export const stockLevelSchema = z
  .strictObject({
    onHand: z.int().min(0).max(MAX_MINOR_UNITS),
    reserved: z.int().min(0).max(MAX_MINOR_UNITS),
  })
  .refine((level) => level.reserved <= level.onHand, {
    message: 'Reserved stock cannot exceed stock on hand.',
  });

export type StockLevel = z.infer<typeof stockLevelSchema>;

export type StockMovementResult = {
  level: StockLevel;
  movements: readonly StockMovement[];
  /** False when the same movement was already recorded, so nothing changed. */
  applied: boolean;
};

/** Stock that can still be promised to a new order. */
export function availableStock(level: StockLevel): number {
  return level.onHand - level.reserved;
}

/** Fails unless the level is whole, non-negative and never reserves more than is on hand. */
export function assertStockLevel(level: StockLevel): void {
  if (!stockLevelSchema.safeParse(level).success) {
    throw new OrderDomainError('STOCK_INVARIANT', 'Stock level is invalid.');
  }
}

/** Identity of a movement: one reserve, release, deduct or restock per order line. */
export function stockMovementKey(movement: StockMovement): string {
  return `${movement.orderId}:${movement.lineId}:${movement.kind}`;
}

/** Finds the recorded movement of a kind for the same order line. */
function findMovement(
  movements: readonly StockMovement[],
  movement: StockMovement,
  kind: StockMovementKind
): StockMovement | undefined {
  return movements.find(
    (existing) =>
      existing.orderId === movement.orderId &&
      existing.lineId === movement.lineId &&
      existing.kind === kind
  );
}

/** Fails when the movement is not allowed after the movements already recorded for the line. */
function assertMovementAllowed(movements: readonly StockMovement[], movement: StockMovement): void {
  if (movement.kind === 'release' || movement.kind === 'deduct') {
    const reserved = findMovement(movements, movement, 'reserve');
    const settled =
      findMovement(movements, movement, 'release') ?? findMovement(movements, movement, 'deduct');
    if (!reserved || settled) {
      throw new OrderDomainError(
        'STOCK_MOVEMENT_NOT_ALLOWED',
        `Cannot ${movement.kind} stock that is not an open reservation.`
      );
    }
    if (reserved.quantity !== movement.quantity) {
      throw new OrderDomainError(
        'STOCK_MOVEMENT_NOT_ALLOWED',
        `A ${movement.kind} must cover the whole reservation.`
      );
    }
  }
  if (movement.kind === 'restock') {
    const deducted = findMovement(movements, movement, 'deduct');
    if (!deducted || movement.quantity > deducted.quantity) {
      throw new OrderDomainError(
        'STOCK_MOVEMENT_NOT_ALLOWED',
        'Only deducted stock can be restocked, up to the deducted quantity.'
      );
    }
    if (movement.inspected !== true) {
      throw new OrderDomainError(
        'RESTOCK_NOT_INSPECTED',
        'Returned goods are restocked only after inspection.'
      );
    }
  }
}

/** Applies the quantity change of a movement to the level; a reserve needs available stock. */
function applyToLevel(level: StockLevel, movement: StockMovement): StockLevel {
  if (movement.kind === 'reserve') {
    if (movement.quantity > availableStock(level)) {
      throw new OrderDomainError('INSUFFICIENT_STOCK', 'Not enough available stock.');
    }
    return { onHand: level.onHand, reserved: level.reserved + movement.quantity };
  }
  if (movement.kind === 'release') {
    return { onHand: level.onHand, reserved: level.reserved - movement.quantity };
  }
  if (movement.kind === 'deduct') {
    return {
      onHand: level.onHand - movement.quantity,
      reserved: level.reserved - movement.quantity,
    };
  }
  return { onHand: level.onHand + movement.quantity, reserved: level.reserved };
}

/**
 * Applies one movement to a stock level and returns the new level and ledger. A repeat of a
 * recorded movement is a no-op (exactly once); the same key with another quantity is a conflict.
 */
export function applyStockMovement(
  level: StockLevel,
  movements: readonly StockMovement[],
  movement: StockMovement
): StockMovementResult {
  assertStockLevel(level);
  if (!orderQuantitySchema.safeParse(movement.quantity).success) {
    throw new OrderDomainError('STOCK_INVARIANT', 'Movement quantity must be a whole number.');
  }
  const duplicate = findMovement(movements, movement, movement.kind);
  if (duplicate) {
    if (duplicate.quantity !== movement.quantity) {
      throw new OrderDomainError(
        'STOCK_MOVEMENT_CONFLICT',
        'The same movement was recorded with another quantity.'
      );
    }
    return { level, movements, applied: false };
  }
  assertMovementAllowed(movements, movement);
  const next = applyToLevel(level, movement);
  assertStockLevel(next);
  return { level: next, movements: [...movements, movement], applied: true };
}

/** A manual stock adjustment (count correction); it can never take on-hand below what is reserved. */
export function adjustOnHand(level: StockLevel, delta: number): StockLevel {
  assertStockLevel(level);
  const next = { onHand: level.onHand + delta, reserved: level.reserved };
  if (!Number.isSafeInteger(delta) || !stockLevelSchema.safeParse(next).success) {
    throw new OrderDomainError('STOCK_INVARIANT', 'Adjustment would break the stock invariant.');
  }
  return next;
}
