import { ApiError } from '@repo/api-client';
import {
  API_ERROR_CODES,
  MAX_MINOR_UNITS,
  type Permission,
  type ReturnPositionLine,
  type ReturnPositionResponse,
} from '@repo/contracts';

import type { OrderTarget } from './api/orderRequests';
import {
  CURRENCY_SYMBOL,
  MINOR_UNIT_DIGITS,
  MINOR_UNITS_PER_MAJOR,
  ORDER_DETAIL_STRINGS,
  ORDER_MONTH_LABELS,
} from './constants';
import type { MinorAmountParseResult, OrderErrorView } from './types';

/** Groups the whole-rupee digits the Indian way: the last three, then pairs (12,34,567). */
function groupIndianDigits(digits: string): string {
  if (digits.length <= 3) {
    return digits;
  }
  const lastThree = digits.slice(-3);
  const leading = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${leading},${lastThree}`;
}

/** Shows an amount in paise as rupees with Indian digit grouping and two decimals, computed without floats. */
export function formatMinorAmount(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const absolute = Math.abs(minor);
  const whole = Math.trunc(absolute / MINOR_UNITS_PER_MAJOR).toString();
  const fraction = (absolute % MINOR_UNITS_PER_MAJOR).toString().padStart(MINOR_UNIT_DIGITS, '0');
  return `${sign}${CURRENCY_SYMBOL}${groupIndianDigits(whole)}.${fraction}`;
}

/** Reads a rupee amount typed by a seller ("1250", "1,250.5", "₹1250.50") into paise, rejecting anything that is not an exact amount above zero. */
export function parseRupeeAmount(text: string): MinorAmountParseResult {
  const cleaned = text.trim().replace(/[\s,]/g, '').replace(CURRENCY_SYMBOL, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, message: 'Enter an amount in rupees, such as 1250 or 1250.50.' };
  }
  const [whole = '', fraction = ''] = cleaned.split('.');
  if (whole.length > 10) {
    return { ok: false, message: 'This amount is too large.' };
  }
  const minor =
    Number(whole) * MINOR_UNITS_PER_MAJOR + Number(fraction.padEnd(MINOR_UNIT_DIGITS, '0'));
  if (minor > MAX_MINOR_UNITS) {
    return { ok: false, message: 'This amount is too large.' };
  }
  if (minor <= 0) {
    return { ok: false, message: 'Enter an amount above zero.' };
  }
  return { ok: true, minor };
}

/** Shows a timestamp as "1 Dec 2026, 3:30 pm" in the device's local time, without relying on Intl. */
export function formatOrderDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const hours = date.getHours();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const meridiem = hours < 12 ? 'am' : 'pm';
  return `${date.getDate()} ${ORDER_MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}, ${hour12}:${minutes} ${meridiem}`;
}

/** Keeps only the string field messages of a server error, dropping any nested value a caller cannot show. */
function toFieldMessageMap(fields: Record<string, unknown> | undefined): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (typeof value === 'string') {
      messages[key] = value;
    }
  }
  return messages;
}

/** Maps a failed request to the kind, copy and field messages the screen shows; the server's status and code decide the kind. */
export function toOrderErrorView(error: unknown): OrderErrorView {
  if (!(error instanceof ApiError)) {
    const isNetworkFailure = error instanceof TypeError;
    return {
      kind: isNetworkFailure ? 'network' : 'unknown',
      message: isNetworkFailure
        ? ORDER_DETAIL_STRINGS.networkBody
        : ORDER_DETAIL_STRINGS.unknownBody,
      fields: {},
    };
  }
  const fields = toFieldMessageMap(error.fields);
  switch (error.status) {
    case 401:
      return { kind: 'unauthorized', message: ORDER_DETAIL_STRINGS.unauthorizedBody, fields };
    case 403:
      return { kind: 'forbidden', message: ORDER_DETAIL_STRINGS.forbiddenBody, fields };
    case 404:
      return { kind: 'notFound', message: ORDER_DETAIL_STRINGS.notFoundBody, fields };
    case 409:
      return error.code === API_ERROR_CODES.ORDER_VERSION_CONFLICT
        ? { kind: 'versionConflict', message: ORDER_DETAIL_STRINGS.versionConflictBody, fields }
        : { kind: 'idempotencyConflict', message: error.message, fields };
    case 422:
      return { kind: 'validation', message: error.message, fields };
    case 503:
      return { kind: 'gate', message: ORDER_DETAIL_STRINGS.gateNotice, fields };
    default:
      return { kind: 'unknown', message: ORDER_DETAIL_STRINGS.unknownBody, fields };
  }
}

/** Reduces a permission set to one stable string, whatever its order, so a changed role changes the cache scope. */
export function buildPermissionsKey(permissions: readonly Permission[]): string {
  return [...new Set(permissions)].sort().join(',');
}

/** Whether a failed read means the user has lost access to this order: no session, no permission or no such order. */
export function isAccessLostError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

/** Whether a member may open orders at all; without the read permission nothing is requested or shown. */
export function canReadOrders(permissions: readonly Permission[]): boolean {
  return permissions.includes('orders.read');
}

/** Whether the target names a user, a workspace and an order; an incomplete target never reads or writes. */
export function isOrderTargetComplete({
  userId,
  workspaceId,
  orderId,
}: {
  userId: string;
  workspaceId: string;
  orderId: string;
}): boolean {
  return userId.length > 0 && workspaceId.length > 0 && orderId.length > 0;
}

/** One string naming the user, workspace and role a request is made under; any change of them is a change of access. */
export function buildAccessScopeKey({
  userId,
  workspaceId,
  permissions,
}: {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
}): string {
  return [userId, workspaceId, buildPermissionsKey(permissions)].join('|');
}

/** The access scope plus the order, so a screen opened for another order, user, workspace or role starts afresh. */
export function buildOrderScopeKey(target: OrderTarget): string {
  return `${buildAccessScopeKey(target)}|${target.orderId}`;
}

/** The refusal shown, without a request, when the member has no permission to read orders. */
export function createNoReadAccessError(): ApiError {
  return new ApiError(403, API_ERROR_CODES.FORBIDDEN, ORDER_DETAIL_STRINGS.forbiddenBody);
}

/** True when the stock record was read for the same version and return status the order shows, so the two never disagree on screen. */
export function isReturnPositionCurrent(
  order: { version: number; returnStatus: string },
  position: Pick<ReturnPositionResponse, 'orderVersion' | 'returnStatus'>
): boolean {
  return position.orderVersion === order.version && position.returnStatus === order.returnStatus;
}

/** The lines a restock can still name: shipped units and no restock recorded yet (a line is restocked once). */
export function listRestockableLines(lines: readonly ReturnPositionLine[]): ReturnPositionLine[] {
  return lines.filter((line) => line.deductedQuantity > 0 && line.restockedQuantity === null);
}

/** One reviewed restock line: the line, the units to put back and the shipped cap that was shown when it was reviewed. */
export type ReviewedRestockLine = { orderItemId: string; quantity: number; cap: number };

/** Why a reviewed restock may not be sent now; none of them is a server refusal, nothing was sent. */
export type RestockPreconditionReason =
  'permission' | 'stale' | 'closed' | 'lineChanged' | 'retired' | 'offline';

/** The refusal raised at dispatch when the reviewed restock no longer matches the verified stock record. */
export class RestockPreconditionError extends Error {
  readonly reason: RestockPreconditionReason;

  constructor(reason: RestockPreconditionReason) {
    super(`restock_precondition_${reason}`);
    this.name = 'RestockPreconditionError';
    this.reason = reason;
  }
}

/**
 * Checks, with no I/O, that a reviewed restock can be sent against the verified stock record: the member may
 * restock, the record was read for this order version and is not being refreshed, a restock is open, the lines
 * to send are exactly the reviewed ones, and every line is still open with the same shipped cap and a quantity
 * within it. Returns the first reason it cannot, or null.
 */
export function checkRestockPrecondition({
  position,
  order,
  permitted,
  refreshing,
  reviewed,
  sent,
}: {
  position: ReturnPositionResponse | undefined;
  order: { version: number; returnStatus: string };
  permitted: boolean;
  refreshing: boolean;
  reviewed: readonly ReviewedRestockLine[];
  sent: readonly { orderItemId: string; quantity: number }[];
}): RestockPreconditionReason | null {
  if (!permitted) return 'permission';
  if (!position || refreshing || !isReturnPositionCurrent(order, position)) return 'stale';
  if (!position.restockOpen) return 'closed';
  const open = listRestockableLines(position.lines);
  const sameLines =
    reviewed.length > 0 &&
    sent.length === reviewed.length &&
    reviewed.every((line) =>
      sent.some((item) => item.orderItemId === line.orderItemId && item.quantity === line.quantity)
    );
  const withinCaps = reviewed.every((line) => {
    const current = open.find((candidate) => candidate.orderItemId === line.orderItemId);
    return (
      current !== undefined &&
      current.deductedQuantity === line.cap &&
      Number.isInteger(line.quantity) &&
      line.quantity >= 1 &&
      line.quantity <= current.deductedQuantity
    );
  });
  return sameLines && withinCaps ? null : 'lineChanged';
}
